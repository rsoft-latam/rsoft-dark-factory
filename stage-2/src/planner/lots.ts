import { hazardsOf, isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { forecast } from './forecast.ts';
import type { PlanDeployment, PlanExposure, PlanInput } from './types.ts';

export interface Tuning {
  days: number; horizon: number; turn: number; fade: number; unknown: number; release: number;
}
export const TUNING: Tuning = {
  /** The days ahead in which a slot is looked for. */
  days: 14,
  /** Days over which a slot's saving is counted, at most. */
  horizon: 28,
  turn: 100,
  /** What a day ahead counts for, against the day before it. */
  fade: 0.97,
  /** How much of the forecast of new advisories is trusted. */
  unknown: 0.5,
  /** Days a fix that an advisory names is expected to take until it is released. */
  release: 3,
};

/** Days from opening to the fix-by day (spec §9). */
const daysToFix = (severity: number): number =>
  (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

/** One slot's worth of work: one package moved to one release, on one deployment in `plain`,
 * and on any number of them in the other ecosystems. */
export interface Lot {
  shelf: Shelf;
  target: number;
  members: PlanDeployment[];
  /** What moving a member on a day ahead saves until the horizon, by member and then by day.
   * Zero on days on which a plan may not upgrade it. */
  worth: Float64Array;
}

/** Every lot that would save something. With `always`, every deployment counts as open every day. */
export function lots(
  input: PlanInput, shelves: ReadonlyMap<string, Shelf>, T: Tuning, always = false,
): Lot[] {
  const { day } = input;
  const H = T.horizon;
  const D = T.days;
  const future = forecast(input, shelves);
  const ones = new Float64Array(H + 1);
  const ramp = new Float64Array(H + 1);
  for (let ahead = 0; ahead < H; ahead += 1) {
    const fade = T.fade ** ahead;
    ones[ahead + 1] = ones[ahead]! + fade;
    ramp[ahead + 1] = ramp[ahead]! + fade * ahead;
  }
  const span = H + 1;
  const load = new Float64Array(input.advisories.size * span);
  const order = new Map<string, number>();
  for (const advisory of input.advisories.values()) {
    const base = order.size * span;
    order.set(advisory.advisory_id, order.size);
    for (let ahead = 0; ahead < H; ahead += 1) {
      load[base + ahead + 1] = load[base + ahead]!
        + T.fade ** ahead * advisory.severity * future.exploitation(advisory, ahead);
    }
  }
  const fresh = new Int32Array(order.size);
  for (const { advisory, index } of hazardsOf(shelves).values()) {
    fresh[index] = Math.min(H, daysToFix(advisory.severity) + 1);
  }
  const exposed = new Map<string, PlanExposure[]>();
  for (const exposure of input.exposures) {
    const mine = exposed.get(exposure.deployment_id);
    if (mine) mine.push(exposure);
    else exposed.set(exposure.deployment_id, [exposure]);
  }

  // Per package, the deployments behind its newest release, with what every release would cost.
  interface Runner { deployment: PlanDeployment; running: number; late: Int32Array; cost: Float64Array; open: Uint8Array }
  const runners = new Map<string, Runner[]>();
  const risings = new Map<string, Float64Array>();
  for (const deployment of input.deployments.values()) {
    const late = fresh.slice();
    for (const exposure of exposed.get(deployment.deployment_id) ?? []) {
      late[order.get(exposure.advisory_id)!] = Math.max(0, Math.min(H, exposure.fix_by + 1 - day));
    }
    const open = new Uint8Array(D);
    for (let ahead = 0; ahead < D; ahead += 1) open[ahead] = always || isOpen(deployment, day + ahead) ? 1 : 0;
    if (!open.includes(1)) continue;
    for (const [name, version] of deployment.packages) {
      const shelf = shelves.get(name)!;
      const running = shelf.position.get(version)!;
      const newest = shelf.releases.length - 1;
      if (running >= newest) continue;
      let rising = risings.get(name);
      if (!rising) risings.set(name, rising = future.growth(name).map((growth) => T.unknown * growth));
      const cost = new Float64Array(newest + 2);
      for (const { index, runs } of shelf.hazards) {
        if (runs.length === 0 || runs.at(-1)! <= running) continue;
        const base = index * span;
        const whole = load[base + H]!;
        const weight = whole + 4 * (whole - load[base + late[index]!]!);
        for (let i = 0; i < runs.length; i += 2) {
          cost[runs[i]!]! += weight;
          cost[runs[i + 1]!]! -= weight;
        }
      }
      let sum = 0;
      for (let at = 0; at <= newest; at += 1) {
        sum += cost[at]!;
        cost[at] = (sum + rising[Math.min(rising.length - 1, newest - at)]! * ramp[H]!) * deployment.criticality;
      }
      const mine = runners.get(name);
      const runner = { deployment, running, late, cost, open };
      if (mine) mine.push(runner);
      else runners.set(name, [runner]);
    }
  }

  const found: Lot[] = [];
  for (const [name, all] of runners) {
    const shelf = shelves.get(name)!;
    const rising = risings.get(name)!;
    for (const part of shelf.shared ? [all] : all.map((one) => [one])) {
      const newest = shelf.releases.length - 1;
      const saving = new Float64Array(newest + 1);
      for (const { running, cost } of part) {
        for (let at = running + 1; at <= newest; at += 1) {
          if (cost[at]! < cost[running]!) saving[at]! += cost[running]! - cost[at]!;
        }
      }
      let target = -1;
      for (let at = newest; at >= 0; at -= 1) {
        if (!shelf.releases[at]!.yanked && saving[at]! > (target < 0 ? 0 : saving[target]!)) target = at;
      }
      if (target < 0) continue;
      const members = part.filter(({ running, cost }) => running < target && cost[target]! < cost[running]!);
      const worth = new Float64Array(members.length * D);
      members.forEach(({ deployment, running, late, open }, m) => {
        const growthNow = rising[Math.min(rising.length - 1, newest - running)]!;
        const growthThen = rising[Math.min(rising.length - 1, newest - target)]!;
        for (let t = 0; t < D; t += 1) {
          if (open[t] === 0) continue;
          const start = Math.min(H, t);
          const after = ramp[H]! - ramp[start]!;
          let value = growthNow * after - growthThen * (after - start * (ones[H]! - ones[start]!));
          for (const { index, covers, awaited } of shelf.hazards) {
            const now = covers[running]!;
            const then = covers[target]!;
            if (now === then && (now === 0 || !awaited)) continue;
            const base = index * span;
            const whole = load[base + H]!;
            const due = late[index]!;
            const left = awaited && then === 1 ? Math.exp(-start / T.release) : then;
            value += (now - left) * (whole - load[base + start]! + 4 * (whole - load[base + (start > due ? start : due)]!));
          }
          worth[m * D + t] = Math.max(0, value * deployment.criticality);
        }
      });
      found.push({ shelf, target, members: members.map((one) => one.deployment), worth });
    }
  }
  return found;
}
