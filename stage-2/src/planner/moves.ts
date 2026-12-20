import type { Bidder } from './auction.ts';
import { firstFree, hazardsOf } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { forecast } from './forecast.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

export interface Tuning {
  days: number; weeks: number; horizon: number; turn: number;
  fade: number; unknown: number; release: number;
}
/** Found by playing generated quarters. Changing one of them by a third moved the share of the
 * loss removed by less than one point, so none needs to be exact. */
export const TUNING: Tuning = {
  /** A later slot is looked for in this many single days, and then in whole weeks. */
  days: 14,
  weeks: 3,
  /** Days over which a slot's saving is counted, at most and where slots are short. */
  horizon: 35,
  /** Where they are not, the same upgrade soon gets another slot, so what counts is only this
   * part of the days it would take to upgrade everything that is behind; a week at least. */
  turn: 0.7,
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

/** An upgrade and what it is worth in each period open to it. */
export interface Move extends Bidder { upgrade: Upgrade; pair: string }

/** One deployment and package as a key. Neither part can hold a space. */
export const pairOf = (deployment: string, name: string): string => `${deployment} ${name}`;

/** Every upgrade worth a slot, with what it saves in each period open to its deployment. */
export function bids(
  input: PlanInput, shelves: ReadonlyMap<string, Shelf>, starts: readonly number[], T: Tuning,
): Move[] {
  const { day } = input;
  const H = T.horizon;
  const future = forecast(input, shelves);

  // Running totals over the days ahead: of 1, of the day's number, and of each advisory's
  // severity x exploitation, all faded.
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

  // The first day ahead on which an exposure is overdue, by advisory: for one that would open
  // today, and, deployment by deployment, for those open already.
  const fresh = new Int32Array(order.size);
  for (const { advisory, index } of hazardsOf(shelves).values()) {
    fresh[index] = Math.min(H, daysToFix(advisory.severity) + 1);
  }
  const late = new Int32Array(order.size);
  const exposed = new Map<string, PlanExposure[]>();
  for (const exposure of input.exposures) {
    const mine = exposed.get(exposure.deployment_id);
    if (mine) mine.push(exposure);
    else exposed.set(exposure.deployment_id, [exposure]);
  }

  const risings = new Map<string, Float64Array>();
  const moves: Move[] = [];
  for (const deployment of input.deployments.values()) {
    const { criticality, windows } = deployment;
    const open: number[] = [];
    starts.forEach((start, period) => {
      if (period >= T.days || windows.includes((day + start) % 7)) open.push(period);
    });
    late.set(fresh);
    for (const exposure of exposed.get(deployment.deployment_id) ?? []) {
      late[order.get(exposure.advisory_id)!] = Math.max(0, Math.min(H, exposure.fix_by + 1 - day));
    }
    const choice = starts.map((_, period) => open.indexOf(period));
    const ahead = open.map((period) => Math.min(H, starts[period]!));
    for (const [name, version] of deployment.packages) {
      const shelf = shelves.get(name);
      const running = shelf?.position.get(version);
      if (!shelf || running === undefined || running >= shelf.releases.length - 1) continue;
      const newest = shelf.releases.length - 1;
      let rising = risings.get(name);
      if (!rising) {
        rising = future.growth(name).map((growth) => T.unknown * growth);
        risings.set(name, rising);
      }
      const deepest = rising.length - 1;

      // What each newer release would cost until the horizon, and the one that costs least;
      // of equals, the newest.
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
        cost[at] = sum + rising[Math.min(deepest, newest - at)]! * ramp[H]!;
      }
      let target = newest;
      for (let at = newest - 1; at > running; at -= 1) if (cost[at]! < cost[target]!) target = at;
      if (cost[target]! >= cost[running]!) continue;

      const growthNow = rising[Math.min(deepest, newest - running)]!;
      const growthThen = rising[Math.min(deepest, newest - target)]!;
      const worth = new Float64Array(open.length);
      for (let i = 0; i < open.length; i += 1) {
        const start = ahead[i]!;
        const after = ramp[H]! - ramp[start]!;
        worth[i] = growthNow * after - growthThen * (after - start * (ones[H]! - ones[start]!));
      }
      for (const { index, covers, awaited } of shelf.hazards) {
        const now = covers[running]!;
        const then = covers[target]!;
        if (now === then && (now === 0 || !awaited)) continue;
        const base = index * span;
        const whole = load[base + H]!;
        const due = late[index]!;
        for (let i = 0; i < worth.length; i += 1) {
          const start = ahead[i]!;
          const left = awaited && then === 1 ? Math.exp(-start / T.release) : then;
          worth[i]! += (now - left) * (whole - load[base + start]!
            + 4 * (whole - load[base + (start > due ? start : due)]!));
        }
      }
      for (let i = 0; i < worth.length; i += 1) worth[i]! *= criticality;
      moves.push({
        pair: pairOf(deployment.deployment_id, name),
        upgrade: {
          deployment_id: deployment.deployment_id,
          package: name,
          version: shelf.releases[target]!.version,
        },
        periods: open,
        choice,
        worth,
      });
    }
  }
  return moves;
}

/** The deployments and packages whose upgrade can close an open exposure, each with the oldest
 * release that closes one (spec §1, rules 3 and 4): those with a window today, or all. */
export function closable(
  input: PlanInput, shelves: ReadonlyMap<string, Shelf>, onlyToday = true,
): Map<string, Upgrade> {
  const hazards = hazardsOf(shelves);
  const weekday = input.day % 7;
  const found = new Map<string, Upgrade>();
  for (const { deployment_id, advisory_id, package: name, version } of input.exposures) {
    if (onlyToday && !input.deployments.get(deployment_id)!.windows.includes(weekday)) continue;
    const pair = pairOf(deployment_id, name);
    if (found.has(pair)) continue;
    const shelf = shelves.get(name)!;
    const free = firstFree(hazards.get(advisory_id)!, shelf.position.get(version)!);
    if (free >= 0) {
      found.set(pair, { deployment_id, package: name, version: shelf.releases[free]!.version });
    }
  }
  return found;
}
