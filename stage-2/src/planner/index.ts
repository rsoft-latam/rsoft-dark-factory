import type { PackageKey } from '../versions/index.ts';
import { auction } from './auction.ts';
import { catalogue } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { Draft } from './draft.ts';
import { lots } from './lots.ts';
import type { Lot, Outlook } from './lots.ts';
import type { PlanInput, Upgrade } from './types.ts';

export { quickPlan } from './quick.ts';
export type * from './types.ts';

/* The plan of a day is the first day of a schedule for the coming two weeks.
 *
 * A slot moves one package to one release: on one deployment in `plain`, on all that are open
 * that day in the other ecosystems. Each such lot bids for slots on the days ahead. A slot is
 * worth the loss (spec §11) it is expected to save until the horizon: the weights of every
 * exposure the upgrades close, with the rise that fix-by days and likely exploitation bring,
 * against the exposures the new release would have. The slots go where they save most, so a
 * deployment with a window every day gives way today to one whose window comes back in a week.
 * Only what falls on the plan's own day is returned; tomorrow's plan starts again from what is
 * known then. */

const WEEK = 7;
const MOST_DAYS = 14;
const LONGEST_HORIZON = 28;
const LONGEST_SHARED_HORIZON = 14;
/** Where slots are not short, the same upgrade soon gets another one, so what counts is only
 * this part of the days it would take to upgrade everything that is behind. */
const TURN = 0.7;
/** The slots that a package sharing them is taken to need to move all its deployments. */
const SLOTS_PER_SHARED = 2;

/** The day's plan: which upgrades to make with the slots available (spec §10). */
export function plan(input: PlanInput): Upgrade[] {
  if (input.slots <= 0) return [];
  const shelves = catalogue(input);
  const latest = new Map(input.pastPlans.map((past) => [past.day % WEEK, past.slots]));
  // A day to come is expected to have the slots of the latest plan on the same day of the week.
  const expected = Array.from({ length: MOST_DAYS }, (_, ahead) =>
    (ahead === 0 ? input.slots : latest.get((input.day + ahead) % WEEK) ?? input.slots));
  const outlook = outlookFor(input, shelves, expected);
  const all = lots(input, shelves, outlook);

  const draft = new Draft(input.slots);
  const take = ({ shelf, target, members, worth }: Lot): void => {
    members.forEach((deployment, m) => {
      if (worth[m * outlook.days]! > 0) draft.add(deployment, shelf, target);
    });
  };
  for (const { lot } of auction(all, expected.slice(0, outlook.days))) {
    if (draft.isFull) break;
    take(lot);
  }
  draft.fill(input, shelves);
  if (!draft.isFull) {
    // And then to what prevents the most: a slot not used today is lost.
    all.map((lot) => ({ lot, saved: savedToday(lot, outlook.days) }))
      .sort((a, b) => b.saved - a.saved)
      .forEach(({ lot }) => take(lot));
  }
  return draft.upgrades;
}

function savedToday({ members, worth }: Lot, days: number): number {
  return members.reduce((sum, _, m) => sum + worth[m * days]!, 0);
}

/** How far ahead to look, by how long the slots would take to upgrade all that is behind. */
function outlookFor(
  input: PlanInput, shelves: ReadonlyMap<PackageKey, Shelf>, expected: readonly number[],
): Outlook {
  let needed = 0;
  const sharing = new Set<PackageKey>();
  for (const { packages } of input.deployments.values()) {
    for (const [name, version] of packages) {
      const shelf = shelves.get(name)!;
      if (shelf.releases.at(-1)!.version === version) continue;
      if (shelf.shared) sharing.add(name);
      else needed += 1;
    }
  }
  needed += SLOTS_PER_SHARED * sharing.size;
  const perDay = expected.slice(0, WEEK).reduce((sum, slots) => sum + slots, 0) / WEEK;
  const turn = Math.max(WEEK, Math.round((TURN * needed) / perDay));
  return {
    days: Math.min(MOST_DAYS, turn),
    horizon: Math.min(LONGEST_HORIZON, turn),
    sharedHorizon: Math.min(LONGEST_SHARED_HORIZON, turn),
  };
}
