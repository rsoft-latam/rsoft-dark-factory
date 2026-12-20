import { auction } from './auction.ts';
import { catalogue } from './catalog.ts';
import { Draft } from './draft.ts';
import { TUNING, lots } from './lots.ts';
import type { Lot, Tuning } from './lots.ts';
import type { PlanInput, Upgrade } from './types.ts';
export { quickPlan } from './quick.ts';
export type * from './types.ts';


export function plan(input: PlanInput, tuning: Partial<Tuning> = {}): Upgrade[] {
  const T = { ...TUNING, ...tuning };
  const { day, slots } = input;
  if (slots <= 0) return [];
  const shelves = catalogue(input);
  const all = lots(input, shelves, T);
  const latest = new Map(input.pastPlans.map((past) => [past.day % 7, past.slots]));
  const capacity = Array.from({ length: T.days }, (_, ahead) => (ahead === 0 ? slots : latest.get((day + ahead) % 7) ?? slots));
  const bids = auction(all, capacity);
  const ranked = all.map((lot, i) => ({ lot, bid: bids[i]! })).sort((a, b) => b.bid - a.bid);
  const draft = new Draft(slots);
  const take = ({ shelf, target, members, worth }: Lot): void => {
    members.forEach((deployment, m) => {
      if (worth[m * T.days]! > 0) draft.add(deployment, shelf, target);
    });
  };
  for (const { lot, bid } of ranked) {
    if (draft.isFull || bid <= 0) break;
    take(lot);
  }
  draft.fill(input, shelves);
  // And then to what prevents the most: a slot not used today is lost.
  for (const { lot } of ranked) {
    if (draft.isFull) break;
    take(lot);
  }
  return draft.upgrades;
}
