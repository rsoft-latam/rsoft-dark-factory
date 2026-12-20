/** One upgrade competing for a slot in one of several periods. */
export interface Bidder {
  /** The periods it may take, ascending. */
  periods: readonly number[];
  /** For every period, its place in `periods`, or -1. */
  choice: readonly number[];
  /** What each of those periods is worth to it. */
  worth: Float64Array;
}

/** The most sweeps over the periods, and the relative move of a price that still matters. */
const SWEEPS = 20;
const SETTLED = 0.01;
/** Bidders heard for every slot there is. The rest, worth least, would not win one. */
const HEARD = 1.2;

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

/** A bidder's best and second best options at the current prices. */
class Standing {
  readonly bidder: Bidder;
  best = -1;
  first = 0;
  runnerUp = -1;
  second = 0;

  constructor(bidder: Bidder) {
    this.bidder = bidder;
  }

  /** Looks at every option again. An option that is worth no more than its price is none. */
  review(prices: Float64Array): void {
    const { periods, worth } = this.bidder;
    this.best = this.runnerUp = -1;
    this.first = this.second = 0;
    for (let i = 0; i < periods.length; i += 1) {
      const net = worth[i]! - prices[periods[i]!]!;
      if (net > this.first) {
        this.second = this.first;
        this.runnerUp = this.best;
        this.first = net;
        this.best = periods[i]!;
      } else if (net > this.second) {
        this.second = net;
        this.runnerUp = periods[i]!;
      }
    }
  }
}

/** The bidders worth hearing: those with the most to gain, HEARD for every slot. */
function contenders(bidders: readonly Bidder[], slots: Float64Array): readonly Bidder[] {
  const most = Math.ceil(HEARD * slots.reduce((sum, count) => sum + count, 0));
  if (bidders.length <= most) return bidders;
  const gains = new Float64Array(bidders.length);
  bidders.forEach(({ worth }, i) => {
    for (const value of worth) if (value > gains[i]!) gains[i] = value;
  });
  const least = nthLargest(gains.slice(), gains.length, most);
  return bidders.filter((_, i) => gains[i]! > least);
}

/** Prices at which the slots of every period go to the upgrades that gain most from them, when
 * each upgrade takes one slot in the period best for it. Prices start at zero and only rise,
 * one period at a time, to the first bid that finds no slot. So a bidder only has to look at
 * its options again when the price of one of its two best has risen, and one for whom no
 * period is worth its price is out for good. */
export function settle(bidders: readonly Bidder[], slots: Float64Array): Float64Array {
  const prices = new Float64Array(slots.length);
  const bids = new Float64Array(bidders.length);
  let active = contenders(bidders, slots).map((bidder) => new Standing(bidder));
  for (const standing of active) standing.review(prices);
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    let moved = false;
    for (let period = slots.length - 1; period >= 0; period -= 1) {
      let size = 0;
      for (const { bidder, best, first, second } of active) {
        const choice = bidder.choice[period]!;
        if (choice < 0) continue;
        const bid = bidder.worth[choice]! - (best === period ? second : first);
        if (bid > prices[period]!) bids[size++] = bid;
      }
      if (size <= slots[period]!) continue;
      const price = nthLargest(bids, size, slots[period]!);
      moved ||= price > prices[period]! * (1 + SETTLED);
      prices[period] = price;
      for (const standing of active) {
        if (standing.best === period || standing.runnerUp === period) standing.review(prices);
      }
    }
    if (!moved) break;
    active = active.filter((standing) => standing.best >= 0);
  }
  return prices;
}
