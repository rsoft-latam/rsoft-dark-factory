import { compareVersions } from '../version.ts';
import { catalogue } from './catalog.ts';
import { TUNING, bids, closable, pairOf } from './moves.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** How many changed states one ranking serves before it is made again. Making it takes most of
 * the time of a quick plan; a few scans or advisories change little of it. */
const STATES = 25;

/** The upgrades of a whole fleet, the one that saves most first. */
interface Ranking {
  upgrades: readonly Upgrade[];
  /** The state it was made for, and the one it was last used for. */
  madeFor: object;
  usedFor: object;
  states: number;
}

/** Keyed by the fleet's deployments: a reset or an import brings a new fleet, so no ranking
 * outlives its own. */
const rankings = new WeakMap<ReadonlyMap<string, PlanDeployment>, Ranking>();

/** A plan for when many are asked for at once. It keeps to the same rules and ranks upgrades
 * by the loss they are expected to save in a week, without weighing today's window against
 * later ones. The ranking may be older than the state, but whether an upgrade is allowed, and
 * whether an exposure could still be closed, is always decided on the state as it is. */
export function quickPlan(input: PlanInput): Upgrade[] {
  const { day, slots, state, deployments } = input;
  if (slots <= 0) return [];
  const ranking = rankingFor(input);
  const chosen: Upgrade[] = [];
  for (const upgrade of ranking.upgrades) {
    if (chosen.length >= slots) return chosen;
    const deployment = deployments.get(upgrade.deployment_id);
    const running = deployment?.packages.get(upgrade.package);
    if (running === undefined || !deployment!.windows.includes(day % 7)) continue;
    if (ranking.madeFor !== state && compareVersions(upgrade.version, running) <= 0) continue;
    chosen.push(upgrade);
  }
  // Rule 4: a ranking made for this state holds everything that closes an exposure; an older
  // one may lack some.
  if (ranking.madeFor === state || chosen.length >= slots) return chosen;
  const taken = new Set(chosen.map((upgrade) => pairOf(upgrade.deployment_id, upgrade.package)));
  for (const [pair, upgrade] of closable(input, catalogue(input))) {
    if (chosen.length >= slots) break;
    if (!taken.has(pair)) chosen.push(upgrade);
  }
  return chosen;
}

/** The fleet's ranking, made again when there is none, when it has served its time, or when a
 * second plan on the same state shows that the state is there to stay. */
function rankingFor(input: PlanInput): Ranking {
  const { state, deployments } = input;
  const known = rankings.get(deployments);
  if (known?.madeFor === state) return known;
  if (known && known.usedFor !== state && known.states < STATES) {
    known.usedFor = state;
    known.states += 1;
    return known;
  }
  const made = { upgrades: rank(input), madeFor: state, usedFor: state, states: 0 };
  rankings.set(deployments, made);
  return made;
}

function rank(input: PlanInput): Upgrade[] {
  const shelves = catalogue(input);
  const closing = closable(input, shelves, false);
  // One period, starting now and open to every deployment: windows are looked at per day.
  const moves = bids(input, shelves, [0], { ...TUNING, days: 0, weeks: 1, horizon: 7 });
  moves.sort((a, b) => b.worth[0]! - a.worth[0]!);
  for (const { pair } of moves) closing.delete(pair);
  return [...moves.map(({ upgrade }) => upgrade), ...closing.values()];
}
