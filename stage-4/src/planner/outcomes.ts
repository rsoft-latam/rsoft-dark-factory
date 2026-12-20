import type { PackageKey } from '../versions/index.ts';
import type { Catalogue } from './catalog.ts';
import type { Pulse } from './limit.ts';
import type { PlanDeployment, PlanInput, PlanScan, Upgrade } from './types.ts';

/* What became of earlier plans, as far as the scans tell.
 *
 * A team may fail to carry out an upgrade, a whole team may be away for some days, and a scan
 * may come late. The service sees only scans. So for every deployment of every past plan:
 * - the first scan of a later day shows what was carried out;
 * - without one, either everything failed, or the report is late. The more was planned, the
 *   less likely it is that all of it failed;
 * - where nothing at all of a team's upgrades shows, the team was probably away.
 * How often each of this happens is counted in the quarter itself, starting from a weak guess. */

/** The days of plans looked back on. */
const DAYS_BACK = 45;
/** The most days that a scan may be late (stage 4, Late scans). */
const LATEST = 14;
/** No day shows more surely than this that a team was away: at 0 nothing would be left to divide by. */
const LEAST = 1e-300;
/** Away for this many days or more is one state. */
const LONGEST_AWAY = 14;
/** What is assumed before anything is seen, and how many observations that counts for. */
const PRIOR = {
  failed: { share: 0.1, count: 10 }, late: { share: 0.1, count: 10 },
  leaves: { share: 0.01, count: 50 }, returns: { share: 0.25, count: 20 },
};
/** Teams often leave on the same day. A day's own chance of that is counted over all teams, next
 * to so many of the usual one. */
const TEAMS_AS_USUAL = 2;
const ROUNDS = 4;

export interface Outcomes {
  /** The chance that a team carries out what is planned for it `ahead` days from now, next to
   * the failures of single upgrades, which are the same for all. */
  isThere(team: string, ahead: number): number;
  /** The chance that the deployment still runs the package as reported, when earlier plans have
   * upgraded it and no scan has told yet. */
  isCurrent(deployment: PlanDeployment, name: PackageKey): number;
}

/** What one plan has for one deployment, and what is known of it. */
interface Attempt {
  deployment: PlanDeployment;
  upgrades: readonly Upgrade[];
  /** How many were carried out, or null when no scan has told yet. */
  done: number | null;
}

export function outcomesOf(input: PlanInput, catalogue: Catalogue, pulse: Pulse): Outcomes {
  const { day } = input;
  const first = day - DAYS_BACK;
  const later = new Map<PlanDeployment, PlanScan[]>();
  let scans = PRIOR.late.count;
  let late = PRIOR.late.count * PRIOR.late.share;
  for (const deployment of input.deployments.values()) {
    const recent = deployment.scans.filter((scan) => scan.day > first);
    for (const scan of recent) {
      scans += 1;
      if (scan.received > scan.day) late += 1;
    }
    // By day; scans of the same day stay in the order they were accepted.
    later.set(deployment, recent.sort((a, b) => a.day - b.day));
  }
  const lateShare = late / scans;

  /** By team, then by how many days ago. */
  const attempts = new Map<string, Attempt[][]>();
  const days = Math.min(DAYS_BACK, day);
  for (const plan of input.pastPlans) {
    const ago = day - plan.day;
    if (ago < 1 || ago > days) continue;
    pulse();
    const groups = byDeployment(plan.upgrades);
    // In the order of the deployments, so that sums and products come out the same in every copy
    // of the state, whatever order a plan's upgrades are kept in.
    for (const deployment of input.deployments.values()) {
      const upgrades = groups.get(deployment.deployment_id);
      if (!upgrades) continue;
      const scan = later.get(deployment)!.find((one) => one.day > plan.day);
      const done = scan ? upgrades.filter((upgrade) => isDone(catalogue, upgrade, scan)).length : null;
      let mine = attempts.get(deployment.team_id);
      if (!mine) attempts.set(deployment.team_id, mine = Array.from({ length: days + 1 }, () => []));
      mine[ago]!.push({ deployment, upgrades, done });
    }
  }
  const model = new Model(attempts, days, lateShare, pulse);
  const pending = new Map<PlanDeployment, { ago: number; attempt: Attempt }[]>();
  for (const all of attempts.values()) {
    // A report can no longer come for one from before: it is certain that nothing was made.
    for (let ago = Math.min(days, LATEST); ago >= 1; ago -= 1) {
      for (const attempt of all[ago]!) {
        if (attempt.done !== null) continue;
        const known = pending.get(attempt.deployment);
        if (known) known.push({ ago, attempt });
        else pending.set(attempt.deployment, [{ ago, attempt }]);
      }
    }
  }
  const current = new Map<PlanDeployment, ReadonlyMap<PackageKey, number>>();
  return {
    isThere: (team, ahead) => 1 - model.awayIn(team, ahead),
    isCurrent: (deployment, name) => {
      let chances = current.get(deployment);
      if (!chances) current.set(deployment, chances = model.current(pending.get(deployment) ?? [], deployment.team_id));
      return chances.get(name) ?? 1;
    },
  };
}

const grouped = new WeakMap<readonly Upgrade[], Map<string, Upgrade[]>>();

/** A plan's upgrades by deployment. A plan does not change, so this is worked out once. */
function byDeployment(upgrades: readonly Upgrade[]): ReadonlyMap<string, Upgrade[]> {
  let groups = grouped.get(upgrades);
  if (groups) return groups;
  grouped.set(upgrades, groups = new Map());
  for (const upgrade of upgrades) {
    const group = groups.get(upgrade.deployment_id);
    if (group) group.push(upgrade);
    else groups.set(upgrade.deployment_id, [upgrade]);
  }
  return groups;
}

function isDone(catalogue: Catalogue, { package: name, version }: Upgrade, { packages }: PlanScan): boolean {
  const running = packages.get(name);
  const position = catalogue.shelves.get(name)?.position;
  return running !== undefined && position!.get(running)! >= position!.get(version)!;
}

/** The chance that a scan of `ago - 1` days ago, if it is late, is still to come. */
const stillLate = (ago: number): number => Math.max(0, LATEST + 1 - ago) / LATEST;

/** Teams that are there or away, day by day, as a hidden Markov model: a team that is there
 * leaves with a certain chance, and one that has been away for so many days returns with
 * another. Both, and the share of single failures, are fitted to the attempts. */
class Model {
  readonly #attempts: ReadonlyMap<string, readonly (readonly Attempt[])[]>;
  readonly #days: number;
  readonly #lateShare: number;
  #failed = PRIOR.failed.share;
  #leaves = PRIOR.leaves.share;
  /** The same for the days looked back on, by how many days ago. */
  #leavesOn: Float64Array;
  readonly #returns = new Float64Array(LONGEST_AWAY + 1).fill(PRIOR.returns.share);
  /** By team, the chance that it was away, by how many days ago. */
  readonly #away = new Map<string, Float64Array>();
  /** By team, the chances of its state after the last day: there, or away for n days. */
  readonly #last = new Map<string, Float64Array>();
  /** The same for the days to come, as far as asked for. */
  readonly #ahead = new Map<string, Float64Array[]>();

  constructor(attempts: ReadonlyMap<string, readonly (readonly Attempt[])[]>, days: number, lateShare: number, pulse: Pulse) {
    this.#attempts = attempts;
    this.#days = days;
    this.#lateShare = lateShare;
    this.#leavesOn = new Float64Array(days + 1).fill(PRIOR.leaves.share);
    for (let round = 0; round < ROUNDS; round += 1) this.#fit(pulse);
  }

  /** The chance of seeing what is seen of an attempt when its team was there. */
  #seen({ upgrades, done }: Attempt, ago: number): number {
    const none = this.#failed ** upgrades.length;
    if (done === null) return none + (1 - none) * this.#lateShare * stillLate(ago);
    return done === 0 ? none : 1;
  }

  #step(from: Float64Array, leaves = this.#leaves): Float64Array<ArrayBuffer> {
    const to = new Float64Array(LONGEST_AWAY + 1);
    to[0] = from[0]! * (1 - leaves);
    to[1] = from[0]! * leaves;
    for (let n = 1; n <= LONGEST_AWAY; n += 1) {
      to[0] += from[n]! * this.#returns[n]!;
      to[Math.min(LONGEST_AWAY, n + 1)]! += from[n]! * (1 - this.#returns[n]!);
    }
    return to;
  }

  #fit(pulse: Pulse): void {
    const states = LONGEST_AWAY + 1;
    const leftOn = new Float64Array(this.#days + 1);
    const thereOn = new Float64Array(this.#days + 1);
    const left = { seen: PRIOR.leaves.count, yes: PRIOR.leaves.count * PRIOR.leaves.share };
    const stayed = new Float64Array(states).fill(PRIOR.returns.count);
    const returned = new Float64Array(states).fill(PRIOR.returns.count * PRIOR.returns.share);
    let tried = PRIOR.failed.count;
    let failed = PRIOR.failed.count * PRIOR.failed.share;
    for (const [team, all] of this.#attempts) {
      pulse();
      // What the days show, from the first one looked back on to yesterday.
      const there: number[] = [];
      const gone: number[] = [];
      for (let ago = this.#days; ago >= 1; ago -= 1) {
        there.push(Math.max(LEAST, all[ago]!.reduce((product, attempt) => product * this.#seen(attempt, ago), 1)));
        // A team that is away carries out nothing.
        gone.push(all[ago]!.some(({ done }) => done !== null && done > 0) ? 1e-9 : 1);
      }
      const forward: Float64Array[] = [];
      let state = new Float64Array(states);
      state[0] = 1;
      for (let t = 0; t < this.#days; t += 1) {
        if (t > 0) state = this.#step(state, this.#leavesOn[this.#days - t]!);
        let sum = 0;
        for (let n = 0; n < states; n += 1) sum += state[n]! *= n === 0 ? there[t]! : gone[t]!;
        for (let n = 0; n < states; n += 1) state[n]! /= sum || 1;
        forward.push(state);
      }
      this.#last.set(team, state);
      const away = new Float64Array(this.#days + 1);
      let back = new Float64Array(states).fill(1);
      for (let t = this.#days - 1; t >= 0; t -= 1) {
        const now = forward[t]!;
        let sum = 0;
        for (let n = 0; n < states; n += 1) sum += now[n]! * back[n]!;
        away[this.#days - t] = 1 - (now[0]! * back[0]!) / sum;
        if (t === 0) break;
        // The moves between the day before and this one.
        const before = forward[t - 1]!;
        const weight = (n: number): number => (n === 0 ? there[t]! : gone[t]!) * back[n]!;
        const earlier = new Float64Array(states);
        const leaves = this.#leavesOn[this.#days - t]!;
        const leave = leaves * weight(1);
        const stay = (1 - leaves) * weight(0);
        earlier[0] = leave + stay;
        let total = before[0]! * earlier[0]!;
        const come = new Float64Array(states);
        for (let n = 1; n < states; n += 1) {
          come[n] = this.#returns[n]! * weight(0);
          earlier[n] = come[n]! + (1 - this.#returns[n]!) * weight(Math.min(LONGEST_AWAY, n + 1));
          total += before[n]! * earlier[n]!;
        }
        if (total > 0) {
          left.seen += (before[0]! * earlier[0]!) / total;
          left.yes += (before[0]! * leave) / total;
          thereOn[this.#days - t]! += (before[0]! * earlier[0]!) / total;
          leftOn[this.#days - t]! += (before[0]! * leave) / total;
          for (let n = 1; n < states; n += 1) {
            stayed[n]! += (before[n]! * earlier[n]!) / total;
            returned[n]! += (before[n]! * come[n]!) / total;
          }
        }
        const most = Math.max(...earlier) || 1;
        back = earlier.map((value) => value / most);
      }
      this.#away.set(team, away);
      for (let ago = 1; ago <= this.#days; ago += 1) {
        for (const { upgrades, done } of all[ago]!) {
          if (done === null) continue;
          tried += (1 - away[ago]!) * upgrades.length;
          failed += (1 - away[ago]!) * (upgrades.length - done);
        }
      }
    }
    this.#failed = failed / tried;
    this.#leaves = left.yes / left.seen;
    this.#leavesOn = leftOn.map((yes, ago) =>
      (yes + TEAMS_AS_USUAL * this.#leaves) / (thereOn[ago]! + TEAMS_AS_USUAL));
    for (let n = 1; n < states; n += 1) this.#returns[n] = returned[n]! / stayed[n]!;
  }

  /** The chance that the team is away `ahead` days from now. */
  awayIn(team: string, ahead: number): number {
    const state = this.#last.get(team);
    if (!state) return 0;
    let days = this.#ahead.get(team);
    if (!days) this.#ahead.set(team, days = []);
    while (days.length <= ahead) days.push(this.#step(days.at(-1) ?? state));
    return 1 - days[ahead]![0]!;
  }

  /** For every package in the attempts without news, the oldest first: the chance that none of
   * them moved it. */
  current(pending: readonly { ago: number; attempt: Attempt }[], team: string): Map<PackageKey, number> {
    const chances = new Map<PackageKey, number>();
    if (pending.length === 0) return chances;
    const away = this.#away.get(team)!;
    let nothingYet = 1;
    let total = 0;
    const within = new Map<PackageKey, number[]>();
    const steps = pending.map(({ ago, attempt: { upgrades } }, i) => {
      for (const { package: name } of upgrades) {
        const known = within.get(name);
        if (known) known.push(i);
        else within.set(name, [i]);
      }
      // That one upgrade was not made, and that none was.
      const one = away[ago]! + (1 - away[ago]!) * this.#failed;
      const none = away[ago]! + (1 - away[ago]!) * this.#failed ** upgrades.length;
      // The first attempt that changed something is this one, and the report of it is late.
      const weight = nothingYet * this.#lateShare * stillLate(ago);
      total += weight * (1 - none);
      nothingYet *= none;
      return { one, none, weight };
    });
    for (const [name, attempts] of within) {
      let unmoved = 0;
      // The chance that the attempts after this one did not move it either.
      let later = 1;
      let next = attempts.length - 1;
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        const { one, none, weight } = steps[i]!;
        const isIn = attempts[next] === i;
        unmoved += weight * (isIn ? one - none : 1 - none) * later;
        if (!isIn) continue;
        later *= one;
        next -= 1;
      }
      chances.set(name, (unmoved + nothingYet) / (total + nothingYet));
    }
    return chances;
  }
}
