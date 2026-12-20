/**
 * Moments: requests are ordered by day, and those of one day by the order they were accepted in.
 * A late scan has an earlier day than requests accepted before it.
 */
import { lowerBound } from "./order.ts";

export interface Moment {
  readonly day: number;
  /** The place among all accepted requests. */
  readonly seq: number;
}

/** A moment that has come when everything accepted so far is known. */
export const ALL = Number.POSITIVE_INFINITY;

export function isLater(a: Moment, b: Moment): boolean {
  return a.day > b.day || (a.day === b.day && a.seq > b.seq);
}

/** Puts something new into a list that is in order of moments: after all others of its day. */
export function insertMoment<Item extends Moment>(list: Item[], item: Item): void {
  list.splice(endOfDay(list, item.day), 0, item);
}

/**
 * The place of the last item up to the end of a day among those accepted before `cut`, or -1.
 * The list is in order of moments.
 */
export function lastPlace(list: readonly Moment[], day: number, cut: number): number {
  return earlierPlace(list, endOfDay(list, day), cut);
}

/** The place of the last item before `place` among those accepted before `cut`, or -1. */
export function earlierPlace(list: readonly Moment[], place: number, cut: number): number {
  let earlier = place - 1;
  while (earlier >= 0 && list[earlier]!.seq >= cut) earlier -= 1;
  return earlier;
}

function endOfDay(list: readonly Moment[], day: number): number {
  return lowerBound(list, day + 1, (one, wanted) => one.day - wanted);
}
