import { edge, settle } from './auction.ts';
import { catalogue } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { TUNING, bids, closable } from './moves.ts';
import type { Move, Tuning } from './moves.ts';
import type { PlanInput, Upgrade } from './types.ts';

export { quickPlan } from './quick.ts';
export type * from './types.ts';

/* The plan of a day is the first day of a schedule for the coming weeks.
 *
 * Each deployment and package that could move to a newer release bids for one slot, in any of
 * its coming maintenance windows. A slot is worth the loss (spec §11) it is expected to save
 * until the horizon: the weights of every exposure the upgrade closes, with the rise that fix-by
 * days and likely exploitation bring, against the exposures the new release would have. The
 * slots go where they save most, so a deployment with a window every day gives way today to
 * one whose window comes back in a week. Only what falls on the plan's own day is returned;
 * tomorrow's plan starts again from what is known then. */

/** The day's plan: which upgrades to make with the slots available (spec §10). */
export function plan(input: PlanInput, tuning: Partial<Tuning> = {}): Upgrade[] {
  const { slots } = input;
  if (slots <= 0) return [];
  const shelves = catalogue(input);
  const T = lookahead(input, shelves, { ...TUNING, ...tuning });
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

/** The slots expected `ahead` days from now: those of the latest plan on that day of the week. */
function expectedSlots(input: PlanInput): (ahead: number) => number {
  const latest = new Map(input.pastPlans.map((past) => [past.day % 7, past.slots]));
  return (ahead) =>
    (ahead === 0 ? input.slots : latest.get((input.day + ahead) % 7) ?? input.slots);
}

/** The settings with the horizon, and the periods up to it, fitted to how scarce slots are. */
function lookahead(input: PlanInput, shelves: ReadonlyMap<string, Shelf>, T: Tuning): Tuning {
  let behind = 0;
  for (const { packages } of input.deployments.values()) {
    for (const [name, version] of packages) {
      const shelf = shelves.get(name);
      if (shelf && shelf.releases.at(-1)?.version !== version) behind += 1;
    }
  }
  const expected = expectedSlots(input);
  let week = 0;
  for (let ahead = 0; ahead < 7; ahead += 1) week += expected(ahead);
  const turn = Math.round((T.turn * behind * 7) / week);
  const horizon = Math.min(T.horizon, Math.max(7, turn));
  const days = Math.min(T.days, horizon);
  const weeks = Math.min(T.weeks, Math.ceil((horizon - days) / 7));
  return { ...T, horizon, days, weeks };
}

/** The periods ahead: where each starts, in days from now, and the slots expected in it. */
function periods(input: PlanInput, T: Tuning): { starts: number[]; capacity: Float64Array } {
  const expected = expectedSlots(input);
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
