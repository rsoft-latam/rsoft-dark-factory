import type { PackageKey } from '../versions/index.ts';
import { catalogue, isAccepted, isOpen } from './catalog.ts';
import { Draft } from './draft.ts';
import { lots } from './lots.ts';
import type { Lot } from './lots.ts';
import { pick } from './pick.ts';
import type { Move } from './site.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** How many changed states one ranking serves before it is made again. Making it takes most of
 * the time of a quick plan; a few scans or advisories change little of it. */
const STATES = 25;

/** Upgrades that go together, by name: what they save on each deployment, by its id. */
interface Job { moves: readonly { name: PackageKey; version: string; saved: ReadonlyMap<string, number> }[]; members: readonly string[] }

/** The jobs of a whole fleet. */
interface Ranking {
  jobs: readonly Job[];
  /** The state it was made for, and the one it was last used for. */
  madeFor: object;
  usedFor: object;
  states: number;
}

/** Keyed by the fleet's deployments: a reset or an import brings a new fleet, so no ranking
 * outlives its own. */
const rankings = new WeakMap<ReadonlyMap<string, PlanDeployment>, Ranking>();

/** The plans made for a state, by slots and open deployments. */
const plans = new WeakMap<object, Map<string, Upgrade[]>>();

/** The steps that the search for rule 4 may take in one quick plan; see `Draft.fill`. */
const STEPS = 1_000;

/** A plan for when many are asked for at once. It keeps to the same rules and ranks upgrades by
 * the loss they are expected to save in a week on the deployments open that day, without
 * weighing today's windows against later ones. The ranking may be older than the state, but
 * whether an upgrade is allowed, and whether an exposure could still be closed, is always
 * decided on the state as it is. */
export function quickPlan(input: PlanInput): Upgrade[] {
  if (input.slots <= 0) return [];
  // Within a state, a plan depends on the day only by the deployments that are open and the
  // risks that are accepted: else the plan is the same, as the same array.
  // Acceptances run out from day to day, so their number tells which are left.
  let key = `${input.slots} ${input.exposures.filter((one) => isAccepted(one, input.day)).length}`;
  for (const deployment of input.deployments.values()) {
    if (isOpen(deployment, input.day)) key += ` ${deployment.deployment_id}`;
  }
  let made = plans.get(input.state);
  if (!made) plans.set(input.state, made = new Map());
  let plan = made.get(key);
  if (!plan) made.set(key, plan = makePlan(input));
  return plan;
}

function makePlan(input: PlanInput): Upgrade[] {
  const { day, deployments } = input;
  const { jobs } = rankingFor(input);
  const known = catalogue(input);
  const { shelves } = known;
  const open = new Set<string>();
  for (const deployment of deployments.values()) {
    if (isOpen(deployment, day)) open.add(deployment.deployment_id);
  }
  const savedBy = new Map<Move, ReadonlyMap<string, number>>();
  const saving = (deployment: PlanDeployment, moves: readonly Move[]): number =>
    moves.reduce((sum, move) => sum + (savedBy.get(move)?.get(deployment.deployment_id) ?? 0), 0);
  const candidates = jobs.map((job) => {
    const moves = job.moves.map(({ name, version, saved }) => {
      const shelf = shelves.get(name)!;
      const move = { shelf, to: shelf.position.get(version)! };
      savedBy.set(move, saved);
      return move;
    });
    const members = job.members.filter((id) => open.has(id)).map((id) => deployments.get(id)!)
      .filter(({ packages }) => moves.every(({ shelf }) => packages.has(shelf.name)));
    const lot: Lot = { moves, members, worth: new Float64Array(0) };
    return { lot, value: members.reduce((sum, member) => sum + Math.max(0, saving(member, moves)), 0) };
  });
  const draft = new Draft(input, known);
  pick(draft, candidates, saving, () => true);
  draft.fill(input, STEPS);
  return draft.upgrades;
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
  const outlook = { days: 1, horizon: 7, sharedHorizon: 7, ignoreWindows: true };
  const offer = lots(input, catalogue(input), outlook);
  const jobs = offer.lots.map(({ moves, members }) => ({
    moves: moves.map((move) => ({
      name: move.shelf.name,
      version: move.shelf.releases[move.to]!.version,
      saved: new Map(members.map((one) => [one.deployment_id, offer.saving(one, [move])])),
    })),
    members: members.map((member) => member.deployment_id),
  }));
  const made = { jobs, madeFor: state, usedFor: state, states: 0 };
  rankings.set(deployments, made);
  return made;
}
