import { catalogue, isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { Draft } from './draft.ts';
import { lots } from './lots.ts';
import type { PackageKey } from '../versions/index.ts';
import type { PlanDeployment, PlanInput, Upgrade } from './types.ts';

/** How many changed states one ranking serves before it is made again. Making it takes most of
 * the time of a quick plan; a few scans or advisories change little of it. */
const STATES = 25;

/** Moving one package to one release: on whom, and what it saves there. */
interface Job { name: PackageKey; version: string; members: readonly PlanDeployment[]; worth: Float64Array }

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

/** A plan for when many are asked for at once. It keeps to the same rules and ranks packages by
 * the loss their upgrade is expected to save in a week on the deployments open that day,
 * without weighing today's windows against later ones. The ranking may be older than the state,
 * but whether an upgrade is allowed, and whether an exposure could still be closed, is always
 * decided on the state as it is. */
export function quickPlan(input: PlanInput): Upgrade[] {
  const { day, slots, deployments } = input;
  if (slots <= 0) return [];
  const { jobs } = rankingFor(input);
  const shelves = catalogue(input);
  const open = new Set<string>();
  for (const deployment of deployments.values()) {
    if (isOpen(deployment, day)) open.add(deployment.deployment_id);
  }
  const ranked: { shelf: Shelf; target: number; movers: PlanDeployment[]; saved: number }[] = [];
  for (const { name, version, members, worth } of jobs) {
    const shelf = shelves.get(name)!;
    const target = shelf.position.get(version)!;
    if (shelf.releases[target]!.yanked) continue;
    const movers: PlanDeployment[] = [];
    let saved = 0;
    members.forEach(({ deployment_id }, m) => {
      if (!open.has(deployment_id)) return;
      const deployment = deployments.get(deployment_id)!;
      const running = deployment.packages.get(name);
      if (running === undefined || shelf.position.get(running)! >= target) return;
      movers.push(deployment);
      saved += worth[m]!;
    });
    if (movers.length > 0) ranked.push({ shelf, target, movers, saved });
  }
  ranked.sort((a, b) => b.saved - a.saved);
  const draft = new Draft(slots);
  for (const { shelf, target, movers } of ranked) {
    if (draft.isFull) return draft.upgrades;
    for (const deployment of movers) draft.add(deployment, shelf, target);
  }
  draft.fill(input, shelves);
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
  const jobs = lots(input, catalogue(input), outlook).map((lot) => ({
    name: lot.shelf.name,
    version: lot.shelf.releases[lot.target]!.version,
    members: lot.members,
    worth: lot.worth,
  }));
  const made = { jobs, madeFor: state, usedFor: state, states: 0 };
  rankings.set(deployments, made);
  return made;
}
