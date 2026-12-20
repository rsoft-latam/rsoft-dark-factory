import type { PackageKey } from '../versions/index.ts';
import { auction } from './auction.ts';
import { catalogue, isOpen } from './catalog.ts';
import type { Shelf } from './catalog.ts';
import { Draft } from './draft.ts';
import { noLimit, pulseOf, unlessGivenUp } from './limit.ts';
import type { Pulse } from './limit.ts';
import { lots } from './lots.ts';
import type { Lot, Offer, Outlook } from './lots.ts';
import { pick } from './pick.ts';
import type { Choices, Move } from './site.ts';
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
const LONGEST_SHARED_HORIZON = 21;
/** Where slots are not short, the same upgrade soon gets another one, so what counts is only
 * this part of the days it would take to upgrade everything that is behind. */
const TURN = 0.7;
/** The slots that a package sharing them is taken to need to move all its deployments. */
const SLOTS_PER_SHARED = 2;
/** The steps the search for moves that cost nothing may take. */
const JOIN_STEPS = 30_000;

/** The day's plan: which upgrades to make with the slots available (spec §10). Null when it gave
 * up because the time had `expired`, which it asks every few milliseconds. What is kept between
 * plans is written only when it is complete, so giving up leaves nothing half done. */
export function plan(input: PlanInput): Upgrade[];
export function plan(input: PlanInput, expired?: () => boolean): Upgrade[] | null;
export function plan(input: PlanInput, expired?: () => boolean): Upgrade[] | null {
  return unlessGivenUp(() => makePlan(input, expired ? pulseOf(expired) : noLimit));
}

function makePlan(input: PlanInput, pulse: Pulse): Upgrade[] {
  if (input.slots <= 0) return [];
  const known = catalogue(input);
  const { shelves } = known;
  const latest = new Map(input.pastPlans.map((past) => [past.day % WEEK, past.slots]));
  // A day to come is expected to have the slots of the latest plan on the same day of the week.
  const expected = Array.from({ length: MOST_DAYS }, (_, ahead) =>
    (ahead === 0 ? input.slots : latest.get((input.day + ahead) % WEEK) ?? input.slots));
  const outlook = outlookFor(input, shelves, expected);
  const offer = lots(input, known, outlook, pulse);
  const draft = new Draft(input, known, pulse);
  const isOpenToday = ({ worth }: Lot, member: number): boolean => worth[member * outlook.days]! > 0;
  const winners = auction(offer.lots, expected.slice(0, outlook.days), pulse);
  pick(draft, winners.map(({ lot, bid }) => ({ lot, value: bid * lot.moves.length })), offer.saving, isOpenToday);
  join(input, draft, offer);
  draft.fill(input);
  if (draft.left > 0) {
    // And then to what prevents the most: a slot not used today is lost. The plan keeps to the
    // rules already, so when the time expires here, it is taken as far as it has come.
    unlessGivenUp(() => {
      pick(draft, offer.lots.map((lot) => ({ lot, value: savedToday(lot, outlook.days) })), offer.saving, isOpenToday);
    });
    draft.fillSingles(input);
  }
  return draft.upgrades;
}

/** Lets every deployment make the moves that others make anyway, where they save something:
 * their slots are paid for. */
function join(input: PlanInput, draft: Draft, { saving, choicesFor }: Offer): void {
  if (draft.moving.size === 0) return;
  const effort = { left: JOIN_STEPS, pulse: draft.pulse };
  const isFree = (moves: readonly Move[]): boolean => draft.cost(moves) === 0;
  for (const deployment of input.deployments.values()) {
    if (!isOpen(deployment, input.day)) continue;
    draft.pulse();
    const site = draft.site(deployment);
    const choices = choicesFor(deployment);
    const moving: Choices = (shelf, running) =>
      choices(shelf, running).filter((to) => draft.moving.get(shelf)?.has(to));
    for (const shelf of draft.moving.keys()) {
      const index = site.indexOf(shelf.name);
      if (index < 0 || site.moved[index] !== -1) continue;
      for (const to of moving(shelf, site.running[index]!)) {
        const moves = site.complete(index, to, site.shelves.length, moving, effort, isFree);
        if (!moves || saving(deployment, moves) <= 0) continue;
        draft.add(site, moves);
        break;
      }
    }
  }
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
