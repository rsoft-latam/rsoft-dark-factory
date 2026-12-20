import type { Lot } from './lots.ts';

/** How often every day's price is set anew. */
const SWEEPS = 10;
/** Lots of a single upgrade heard for every slot there is. The rest, worth least, win none. */
const HEARD = 1.2;

/** A lot with the days it is planned for. It may be planned for several: each member then moves
 * on the day that is best for it, and a day is worth what it adds to the others. */
class Standing {
  readonly lot: Lot;
  readonly #days: number;
  /** The days planned, ascending. */
  #planned: number[] = [];
  /** What the next call of `settle` makes of them. */
  #ifWon: number[] = [];
  #ifLost: number[] = [];

  constructor(lot: Lot, days: number) {
    this.lot = lot;
    this.#days = days;
  }

  /** The most this lot would pay for `day`, when the other days cost `prices`. */
  bid(day: number, prices: Float64Array, best: Float64Array): number {
    const others = this.#planned.filter((planned) => planned !== day);
    this.#ifWon = this.#ifLost = others;
    this.#saved(others, best);
    const gain = this.#added(day, best);
    if (gain <= 0) return 0;

    // Without the day, the lot would turn to the best other day that is worth its price.
    let instead = 0;
    for (let other = 0; other < this.#days; other += 1) {
      if (other === day || others.includes(other)) continue;
      const net = this.#added(other, best) - prices[other]!;
      if (net <= instead) continue;
      instead = net;
      this.#ifLost = [...others, other];
    }
    // With it, planned days may no longer be worth theirs.
    let freed = 0;
    let kept = [...others, day];
    for (const other of others) {
      const rest = kept.filter((planned) => planned !== other);
      this.#saved(rest, best);
      const loss = this.#added(other, best);
      if (loss >= prices[other]!) continue;
      freed += prices[other]! - loss;
      kept = rest;
    }
    this.#ifWon = kept;
    return gain + freed - instead;
  }

  settle(won: boolean): void {
    this.#planned = won ? this.#ifWon : this.#ifLost;
  }

  /** What each member saves when the lot is planned for these days. */
  #saved(planned: readonly number[], into: Float64Array): void {
    const { members, worth } = this.lot;
    for (let m = 0; m < members.length; m += 1) {
      let most = 0;
      for (const day of planned) most = Math.max(most, worth[m * this.#days + day]!);
      into[m] = most;
    }
  }

  /** What one more day adds to that. */
  #added(day: number, saved: Float64Array): number {
    const { members, worth } = this.lot;
    let sum = 0;
    for (let m = 0; m < members.length; m += 1) {
      const more = worth[m * this.#days + day]! - saved[m]!;
      if (more > 0) sum += more;
    }
    return sum;
  }
}

/** The lots worth hearing: all that share a slot, and the single upgrades worth most. */
function contenders(lots: readonly Lot[], slots: number): readonly Lot[] {
  const most = (lot: Lot): number => lot.worth.reduce((a, b) => Math.max(a, b), 0);
  const single = lots.filter((lot) => !lot.shelf.shared);
  const heard = Math.ceil(HEARD * slots);
  if (single.length <= heard) return lots;
  const worth = Float64Array.from(single, most).sort();
  const least = worth[worth.length - heard]!;
  return lots.filter((lot) => lot.shelf.shared || most(lot) >= least);
}

/** Looks for a price for every day at which its slots go to the lots that gain most from them,
 * and returns the lots that would pay for a slot today, the one that would pay most first.
 * `slots` holds the slots of every day ahead. */
export function auction(lots: readonly Lot[], slots: readonly number[]): { lot: Lot; bid: number }[] {
  const days = slots.length;
  const prices = new Float64Array(days);
  const standings = contenders(lots, slots.reduce((sum, count) => sum + count, 0))
    .map((lot) => new Standing(lot, days));
  const best = new Float64Array(lots.reduce((most, lot) => Math.max(most, lot.members.length), 0));
  const bids = new Float64Array(standings.length);
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    for (let day = days - 1; day >= 0; day -= 1) {
      for (let i = 0; i < bids.length; i += 1) bids[i] = standings[i]!.bid(day, prices, best);
      // The price is the first bid that finds no slot.
      const price = slots[day]! < bids.length ? bids.slice().sort()[bids.length - 1 - slots[day]!]! : 0;
      prices[day] = Math.max(0, price);
      for (let i = 0; i < bids.length; i += 1) standings[i]!.settle(bids[i]! > prices[day]!);
    }
  }
  return standings.map((standing) => ({ lot: standing.lot, bid: standing.bid(0, prices, best) }))
    .filter(({ bid }) => bid > 0)
    .sort((a, b) => b.bid - a.bid);
}
