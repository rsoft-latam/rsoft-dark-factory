import { edge, settle } from './auction.ts';
import type { Bidder } from './auction.ts';
import { catalogue, firstFree, hazardsOf } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { forecast } from './forecast.ts';
import type { PlanExposure, PlanInput, Upgrade } from './types.ts';

export type * from './types.ts';

/* The plan of a day is the first day of a schedule for the coming weeks.
 *
 * Each deployment and package that could move to a newer release bids for one slot, in any of
 * its coming maintenance windows. A slot is worth the loss (spec §11) it is expected to save
 * until HORIZON: the weights of every exposure the upgrade closes, with the rise that fix-by
 * days and likely exploitation bring, against the exposures the new release would have. The
 * slots go where they save most, so a deployment with a window every day gives way today to
 * one whose window comes back in a week. Only what falls on the plan's own day is returned;
 * tomorrow's plan starts again from what is known then. */

/** Single days looked at, then whole weeks: what a later slot may be used for. */
export interface Tuning { days: number; weeks: number; horizon: number; fade: number; unknown: number; release: number }
export const TUNING: Tuning = {
  days: 14,
  weeks: 2,
  /** Days over which a slot's saving is counted. */
  horizon: 28,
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

interface Move extends Bidder { upgrade: Upgrade; pair: string }

const pairOf = (deployment: string, name: string): string => `${deployment} ${name}`;

/** The day's plan: which upgrades to make with the slots available (spec §10). */
export function plan(input: PlanInput, tuning: Partial<Tuning> = {}): Upgrade[] {
  const T = { ...TUNING, ...tuning };
  const { day, slots } = input;
  if (slots <= 0) return [];
  const shelves = catalogue(input);
  const { starts, capacity } = periods(input, T);
  const moves = bids(input, shelves, starts, T);
  const prices = settle(moves, capacity);

  const today: { move: Move; edge: number }[] = [];
  for (const move of moves) {
    if (move.periods[0] === 0) today.push({ move, edge: edge(move, 0, prices) });
  }
  today.sort((a, b) => b.edge - a.edge || b.move.worth[0]! - a.move.worth[0]!);

  const chosen = new Map<string, Upgrade>();
  for (const { move, edge: gain } of today) {
    if (chosen.size >= slots || gain <= 0) break;
    chosen.set(move.pair, move.upgrade);
  }
  if (chosen.size < slots) {
    // Rule 4: slots left over go to whatever still closes an open exposure, best first.
    const closing = closable(input, shelves);
    for (const { move } of today) {
      if (chosen.size >= slots) break;
      if (closing.has(move.pair)) chosen.set(move.pair, move.upgrade);
    }
    for (const [pair, upgrade] of closing) {
      if (chosen.size >= slots) break;
      if (!chosen.has(pair)) chosen.set(pair, upgrade);
    }
    // And then to what prevents the most: a slot not used today is lost.
    for (const { move } of today) {
      if (chosen.size >= slots) break;
      if (move.worth[0]! > 0) chosen.set(move.pair, move.upgrade);
    }
  }
  return [...chosen.values()];
}

/** The periods ahead: where each starts, in days from now, and the slots expected in it. A
 * day to come is expected to have the slots of the latest plan on the same day of the week. */
function periods(input: PlanInput, T: Tuning): { starts: number[]; capacity: Float64Array } {
  const latest = new Map(input.pastPlans.map((past) => [past.day % 7, past.slots]));
  const expected = (ahead: number): number =>
    (ahead === 0 ? input.slots : latest.get((input.day + ahead) % 7) ?? input.slots);
  const starts: number[] = [];
  const capacity = new Float64Array(T.days + T.weeks);
  for (let ahead = 0; ahead < T.days; ahead += 1) {
    starts.push(ahead);
    capacity[ahead] = expected(ahead);
  }
  for (let week = 0; week < T.weeks; week += 1) {
    const first = T.days + 7 * week;
    starts.push(first + 3);
    for (let i = 0; i < 7; i += 1) capacity[T.days + week]! += expected(first + i);
  }
  return { starts, capacity };
}

/** Every upgrade worth a slot, with what it saves in each period open to its deployment. */
function bids(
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

/** The deployments and packages whose upgrade today can close an open exposure, each with the
 * oldest release that closes one (spec §1, rules 3 and 4). */
function closable(
  input: PlanInput, shelves: ReadonlyMap<string, Shelf>,
): Map<string, Upgrade> {
  const hazards = hazardsOf(shelves);
  const found = new Map<string, Upgrade>();
  for (const { deployment_id, advisory_id, package: name, version } of input.exposures) {
    const pair = pairOf(deployment_id, name);
    if (found.has(pair)) continue;
    if (!input.deployments.get(deployment_id)?.windows.includes(input.day % 7)) continue;
    const shelf = shelves.get(name)!;
    const free = firstFree(hazards.get(advisory_id)!, shelf.position.get(version)!);
    if (free >= 0) {
      found.set(pair, { deployment_id, package: name, version: shelf.releases[free]!.version });
    }
  }
  return found;
}
