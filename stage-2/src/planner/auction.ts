import type { Lot } from './lots.ts';

const SWEEPS = 10;

/** A lot with the days it is planned for. A lot may be planned for several days: each member
 * then moves on the day that is best for it. */
class Standing {
  readonly lot: Lot;
  readonly chosen: Uint8Array;
  readonly size: number;
  constructor(lot: Lot, days: number) { this.lot = lot; this.chosen = new Uint8Array(days); this.size = lot.members.length; }

  /** What its members save with the chosen days, without `skip`. */
  #best(skip: number, into: Float64Array): void {
    const D = this.chosen.length; const { worth } = this.lot;
    for (let m = 0; m < this.size; m += 1) { let best = 0; for (let t = 0; t < D; t += 1) if (this.chosen[t] === 1 && t !== skip && worth[m * D + t]! > best) best = worth[m * D + t]!; into[m] = best; }
  }

  /** The most this lot should pay for `day`; `settle` then takes the day or leaves it. */
  bid(day: number, prices: Float64Array, base: Float64Array): { bid: number; settle: (won: boolean) => void } {
    const D = this.chosen.length; const { worth } = this.lot; const n = this.size;
    this.#best(day, base);
    let gain = 0; for (let m = 0; m < n; m += 1) { const w = worth[m * D + day]!; if (w > base[m]!) gain += w - base[m]!; }
    if (gain <= 0) return { bid: 0, settle: () => { this.chosen[day] = 0; } };
    // Without the day: the best other day it could still add.
    let other = 0, at = -1;
    for (let t = 0; t < D; t += 1) { if (t === day || this.chosen[t] === 1) continue; let add = 0; for (let m = 0; m < n; m += 1) { const w = worth[m * D + t]!; if (w > base[m]!) add += w - base[m]!; } add -= prices[t]!; if (add > other) { other = add; at = t; } }
    // With it: the chosen days that are then not worth their price.
    let freed = 0; const drop: number[] = [];
    for (let o = 0; o < D; o += 1) {
      if (this.chosen[o] === 0 || o === day) continue;
      let loss = 0;
      for (let m = 0; m < n; m += 1) { const w = worth[m * D + o]!; let best = worth[m * D + day]!; if (w <= best) continue; for (let t = 0; t < D; t += 1) if (this.chosen[t] === 1 && t !== o && t !== day && !drop.includes(t) && worth[m * D + t]! > best) best = worth[m * D + t]!; if (w > best) loss += w - best; }
      if (loss < prices[o]!) { freed += prices[o]! - loss; drop.push(o); }
    }
    return { bid: gain + freed - other, settle: (won) => { if (won) { this.chosen[day] = 1; for (const o of drop) this.chosen[o] = 0; } else { this.chosen[day] = 0; if (at >= 0) this.chosen[at] = 1; } } };
  }
}

/** Prices the days so that every one has takers for no more slots than it has, and returns
 * what each lot would pay for today at those prices. */
export function auction(all: readonly Lot[], slots: readonly number[], sweeps = SWEEPS): Float64Array {
  const D = slots.length; const prices = new Float64Array(D);
  const standings = all.map((lot) => new Standing(lot, D));
  const base = new Float64Array(all.reduce((most, lot) => Math.max(most, lot.members.length), 0));
  const bids = new Float64Array(all.length);
  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    for (let day = D - 1; day >= 0; day -= 1) {
      const offers = standings.map((standing) => standing.bid(day, prices, base));
      offers.forEach((offer, i) => { bids[i] = offer.bid; });
      const sorted = bids.slice().sort(); const last = sorted.length - 1 - slots[day]!;
      prices[day] = last >= 0 ? Math.max(0, sorted[last]!) : 0;
      offers.forEach((offer) => offer.settle(offer.bid > prices[day]!));
    }
  }
  standings.forEach((standing, i) => { bids[i] = standing.bid(0, prices, base).bid; });
  return bids;
}
