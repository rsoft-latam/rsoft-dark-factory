/** One upgrade competing for a slot in one of several periods. */
export interface Bidder {
  /** The periods it may take, ascending. */
  periods: readonly number[];
  /** What each of those periods is worth to it. */
  worth: Float64Array;
}

/** The most sweeps over the periods, and the relative move of a price that still matters. */
const SWEEPS = 40;
const SETTLED = 0.002;

/** The value at position `rank` (0 is the largest) of the first `size` numbers of `values`. */
function nthLargest(values: Float64Array, size: number, rank: number): number {
  return values.subarray(0, size).sort()[size - 1 - rank]!;
}

/** What the period at `choice` is worth to a bidder beyond its best other option. */
export function edge(bidder: Bidder, choice: number, prices: Float64Array): number {
  const { periods, worth } = bidder;
  let other = 0;
  for (let i = 0; i < periods.length; i += 1) {
    if (i === choice) continue;
    const net = worth[i]! - prices[periods[i]!]!;
    if (net > other) other = net;
  }
  return worth[choice]! - other;
}

/** Prices at which the slots of every period go to the upgrades that gain most from them, when
 * each upgrade takes one slot in the period best for it. Prices start at zero and only rise,
 * one period at a time, to the first bid that finds no slot; so a bidder for whom no period
 * is worth its price can be left out from then on. */
export function settle(bidders: readonly Bidder[], slots: Float64Array): Float64Array {
  const prices = new Float64Array(slots.length);
  const bids = new Float64Array(bidders.length);
  let active = bidders;
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    let moved = false;
    for (let period = slots.length - 1; period >= 0; period -= 1) {
      let size = 0;
      for (const bidder of active) {
        const choice = bidder.periods.indexOf(period);
        if (choice < 0) continue;
        const bid = edge(bidder, choice, prices);
        if (bid > prices[period]!) bids[size++] = bid;
      }
      if (size <= slots[period]!) continue;
      const price = nthLargest(bids, size, slots[period]!);
      moved ||= price > prices[period]! * (1 + SETTLED);
      prices[period] = price;
    }
    if (!moved) break;
    active = active.filter(({ periods, worth }) =>
      periods.some((period, i) => worth[i]! > prices[period]!));
  }
  return prices;
}
