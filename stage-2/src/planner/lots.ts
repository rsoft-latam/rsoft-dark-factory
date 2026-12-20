import type { PackageKey } from '../versions/index.ts';
import { isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { forecast } from './forecast.ts';
import type { Forecast } from './forecast.ts';
import type { PlanDeployment, PlanInput } from './types.ts';

/** What a day ahead counts for, against the day before it. */
const FADE = 0.97;
/** How much of the forecast of new advisories is trusted. */
const TRUST = 0.5;
/** The same for what they will do to a release after a package has moved to it, where a slot is
 * shared: such a package soon moves again. */
const TRUST_AFTER_SHARED = 0.25;
/** Days a fix that an advisory names is expected to take until it is released. */
const DAYS_TO_RELEASE = 3;
/** The factor of spec §11 for an overdue exposure, less the 1 that counts anyway. */
const OVERDUE = 4;

/** Days from opening to the fix-by day (spec §9). */
const daysToFix = (severity: number): number =>
  (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

/** How far ahead to look. */
export interface Outlook {
  /** The days ahead on which a slot may be used. */
  days: number;
  /** The days over which its saving is counted: for a package in `plain`, and for one whose
   * upgrades share a slot. */
  horizon: number;
  sharedHorizon: number;
  /** Counts every deployment as open on every day. */
  ignoreWindows?: boolean;
}

/** One slot's worth of work: one package moved to one release, on one deployment in `plain`,
 * and on any number of them in the other ecosystems. */
export interface Lot {
  shelf: Shelf;
  target: number;
  members: readonly PlanDeployment[];
  /** What moving a member on a day ahead saves until the horizon, by member and then by day.
   * Zero on days on which a plan may not upgrade it. */
  worth: Float64Array;
}

/** Running totals over the days up to a horizon, each day faded: entry `n` is the sum of the
 * first `n` days. */
interface Totals {
  horizon: number;
  ones: Float64Array;
  /** Of the day's own number. */
  ramp: Float64Array;
  /** Of each advisory's severity x exploitation, one advisory after the other. */
  load: Float64Array;
}

function totals(input: PlanInput, future: Forecast, horizon: number): Totals {
  const span = horizon + 1;
  const ones = new Float64Array(span);
  const ramp = new Float64Array(span);
  const load = new Float64Array(input.advisories.size * span);
  const fades = Array.from({ length: horizon }, (_, ahead) => FADE ** ahead);
  fades.forEach((fade, ahead) => {
    ones[ahead + 1] = ones[ahead]! + fade;
    ramp[ahead + 1] = ramp[ahead]! + fade * ahead;
  });
  let base = 0;
  for (const advisory of input.advisories.values()) {
    for (let ahead = 0; ahead < horizon; ahead += 1) {
      load[base + ahead + 1] = load[base + ahead]!
        + fades[ahead]! * advisory.severity * future.exploitation(advisory, ahead);
    }
    base += span;
  }
  return { horizon, ones, ramp, load };
}

/** A deployment behind a package's newest release. */
interface Runner {
  deployment: PlanDeployment;
  running: number;
  /** By advisory: in how many days its exposure is overdue, or would be if it opened today. */
  late: Int32Array;
  /** 1 for each day ahead on which a plan may upgrade it. */
  open: Uint8Array;
  /** What every release would cost until the horizon. */
  cost: Float64Array;
}

/** Every lot that would save something. */
export function lots(
  input: PlanInput, shelves: ReadonlyMap<PackageKey, Shelf>, outlook: Outlook,
): Lot[] {
  const future = forecast(input, shelves);
  const single = totals(input, future, outlook.horizon);
  const shared = totals(input, future, outlook.sharedHorizon);
  const found: Lot[] = [];
  for (const [name, runners] of behind(input, shelves, outlook)) {
    const shelf = shelves.get(name)!;
    const until = shelf.shared ? shared : single;
    const growth = future.growth(name);
    for (const runner of runners) runner.cost = costs(shelf, runner, until, growth);
    for (const party of shelf.shared ? [runners] : runners.map((runner) => [runner])) {
      const target = bestTarget(shelf, party);
      if (target < 0) continue;
      const members = party.filter(({ running, cost }) =>
        running < target && cost[target]! < cost[running]!);
      const worth = new Float64Array(members.length * outlook.days);
      members.forEach((member, m) => {
        save(shelf, member, target, until, growth, worth.subarray(m * outlook.days, (m + 1) * outlook.days));
      });
      found.push({ shelf, target, members: members.map((member) => member.deployment), worth });
    }
  }
  return found;
}

/** By package, the deployments that could move to a newer release in the days ahead. */
function behind(
  input: PlanInput, shelves: ReadonlyMap<PackageKey, Shelf>, outlook: Outlook,
): Map<PackageKey, Runner[]> {
  const order = new Map<string, number>();
  const fresh = new Int32Array(input.advisories.size);
  for (const { advisory_id, severity } of input.advisories.values()) {
    fresh[order.size] = daysToFix(severity) + 1;
    order.set(advisory_id, order.size);
  }
  const late = new Map<string, Int32Array>();
  for (const { deployment_id, advisory_id, fix_by } of input.exposures) {
    let mine = late.get(deployment_id);
    if (!mine) late.set(deployment_id, mine = fresh.slice());
    mine[order.get(advisory_id)!] = Math.max(0, fix_by + 1 - input.day);
  }
  const none = new Float64Array(0);
  const runners = new Map<PackageKey, Runner[]>();
  for (const deployment of input.deployments.values()) {
    const open = new Uint8Array(outlook.days);
    for (let ahead = 0; ahead < open.length; ahead += 1) {
      if (outlook.ignoreWindows || isOpen(deployment, input.day + ahead)) open[ahead] = 1;
    }
    if (!open.includes(1)) continue;
    for (const [name, version] of deployment.packages) {
      const shelf = shelves.get(name)!;
      const running = shelf.position.get(version)!;
      if (running === shelf.releases.length - 1) continue;
      const runner = {
        deployment, running, late: late.get(deployment.deployment_id) ?? fresh, open, cost: none,
      };
      const known = runners.get(name);
      if (known) known.push(runner);
      else runners.set(name, [runner]);
    }
  }
  return runners;
}

/** The trusted growth of risk for the release at `at`. */
const growthAt = (shelf: Shelf, growth: Float64Array, at: number): number =>
  growth[Math.min(growth.length - 1, shelf.releases.length - 1 - at)]!;

/** What running each release would cost the deployment until the horizon. */
function costs(shelf: Shelf, runner: Runner, until: Totals, growth: Float64Array): Float64Array {
  const { horizon, load, ramp } = until;
  const { criticality } = runner.deployment;
  const count = shelf.releases.length;
  const cost = new Float64Array(count + 1);
  for (const { index, runs } of shelf.hazards) {
    if (runs.length === 0 || runs.at(-1)! <= runner.running) continue;
    const base = index * (horizon + 1);
    const whole = load[base + horizon]!;
    const weight = whole
      + OVERDUE * (whole - load[base + Math.min(horizon, runner.late[index]!)]!);
    for (let i = 0; i < runs.length; i += 2) {
      cost[runs[i]!]! += weight;
      cost[runs[i + 1]!]! -= weight;
    }
  }
  let sum = 0;
  for (let at = 0; at < count; at += 1) {
    sum += cost[at]!;
    cost[at] = criticality * (sum + TRUST * growthAt(shelf, growth, at) * ramp[horizon]!);
  }
  return cost;
}

/** The release that saves the party most together, the newest of equals; -1 if none saves. */
function bestTarget(shelf: Shelf, party: readonly Runner[]): number {
  const saving = new Float64Array(shelf.releases.length);
  for (const { running, cost } of party) {
    for (let at = running + 1; at < saving.length; at += 1) {
      if (cost[at]! < cost[running]!) saving[at]! += cost[running]! - cost[at]!;
    }
  }
  let target = -1;
  for (let at = saving.length - 1; at >= 0; at -= 1) {
    if (shelf.releases[at]!.yanked) continue;
    if (saving[at]! > (target < 0 ? 0 : saving[target]!)) target = at;
  }
  return target;
}

/** Fills in what moving the deployment to `target` saves, by the day on which it moves. */
function save(
  shelf: Shelf, runner: Runner, target: number, until: Totals, growth: Float64Array,
  worth: Float64Array,
): void {
  const { horizon, ones, ramp, load } = until;
  const { running, late, open, deployment } = runner;
  const growthNow = TRUST * growthAt(shelf, growth, running);
  const growthThen = (shelf.shared ? TRUST_AFTER_SHARED : TRUST) * growthAt(shelf, growth, target);
  for (let day = 0; day < worth.length; day += 1) {
    if (open[day] === 0) continue;
    const after = ramp[horizon]! - ramp[day]!;
    worth[day] = growthNow * after - growthThen * (after - day * (ones[horizon]! - ones[day]!));
  }
  for (const { index, covers, awaited } of shelf.hazards) {
    const now = covers[running]!;
    const then = covers[target]!;
    if (now === then && (now === 0 || !awaited)) continue;
    const base = index * (horizon + 1);
    const whole = load[base + horizon]!;
    const due = Math.min(horizon, late[index]!);
    for (let day = 0; day < worth.length; day += 1) {
      if (open[day] === 0) continue;
      const left = awaited && then === 1 ? Math.exp(-day / DAYS_TO_RELEASE) : then;
      worth[day]! += (now - left) * (whole - load[base + day]!
        + OVERDUE * (whole - load[base + Math.max(day, due)]!));
    }
  }
  for (let day = 0; day < worth.length; day += 1) {
    worth[day] = Math.max(0, worth[day]! * deployment.criticality);
  }
}
