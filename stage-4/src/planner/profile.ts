import type { PackageKey } from '../versions/index.ts';
import { allNewer } from './catalog.ts';
import type { Link, Shelf } from './catalog.ts';

/** One package moved to the release at `to`. */
export interface Move { shelf: Shelf; to: number }

/** Two packages of which one requires the other in some release: seen from one of them, what it
 * asks of the other and what the other asks of it. */
interface Tie { other: number; asks: Link | undefined; asked: Link | undefined }

/** The steps the searches for one profile may take together while its releases stay the same. */
const STEPS = 10_000;
/** How many looks at a release take about as long as a step. */
export const LOOKS = 1_000;

/** What can be upgraded together where certain releases run. Deployments that run the same
 * share it, and it holds as long as no release is added or yanked. */
export class Profile {
  readonly shelves: readonly Shelf[];
  readonly running: readonly number[];
  readonly #index = new Map<PackageKey, number>();
  readonly ties: readonly (readonly Tie[])[];
  /** By package: 1 for each release that requires a package that is not there. */
  readonly #lacking: readonly Uint8Array[];
  /** By package: the releases it can move to alone, ascending; filled in when asked for. */
  readonly #singles: (readonly number[] | undefined)[] = [];
  /** By package and release, the set found, as package and release, or null for none. */
  readonly sets = new Map<number, readonly (readonly [index: number, to: number])[] | null>();
  #fitting: Uint8Array[] | null = null;
  /** The steps left for searches that start from what runs. */
  stepsLeft = STEPS;
  /** Whether a search ran out of steps, so that a set may have been missed. */
  isCut = false;

  constructor(shelves: readonly Shelf[], running: readonly number[]) {
    this.shelves = shelves;
    this.running = running;
    shelves.forEach(({ name }, i) => this.#index.set(name, i));
    const ties = shelves.map(() => new Map<number, Tie>());
    this.#lacking = shelves.map(({ releases, links }, i) => {
      const lacking = new Uint8Array(releases.length);
      for (const [name, link] of links) {
        const other = this.#index.get(name);
        if (other === undefined) {
          link.asks.forEach((asks, at) => { if (asks === 1) lacking[at] = 1; });
          continue;
        }
        const back = shelves[other]!.links.get(shelves[i]!.name);
        ties[i]!.set(other, { other, asks: link, asked: back });
        ties[other]!.set(i, { other: i, asks: back, asked: link });
      }
      return lacking;
    });
    this.ties = ties.map((all) => [...all.values()]);
  }

  indexOf(name: PackageKey): number {
    return this.#index.get(name) ?? -1;
  }

  /** Whether nothing that the release requires is missing altogether. */
  hasAll(index: number, at: number): boolean {
    return this.#lacking[index]![at] === 0;
  }

  singles(index: number): readonly number[] {
    const known = this.#singles[index];
    if (known) return known;
    const singles = allNewer(this.shelves[index]!, this.running[index]!).filter((to) => {
      if (!this.hasAll(index, to)) return false;
      for (const tie of this.ties[index]!) {
        if (!suits(tie, to, this.running[tie.other]!)) return false;
      }
      return true;
    }).reverse();
    this.#singles[index] = singles;
    return singles;
  }

  /** By package and release: whether moving to it can fit at all, as far as looking at every
   * two packages shows. A release that suits neither the running release of a package tied to
   * it nor any newer fitting one is out, and so on until nothing changes. */
  get fitting(): readonly Uint8Array[] {
    return this.#fitting ??= this.#narrow();
  }

  #narrow(): Uint8Array[] {
    let looks = 0;
    const fitting = this.shelves.map((shelf, i) => {
      const fits = new Uint8Array(shelf.releases.length);
      for (const at of allNewer(shelf, this.running[i]!)) if (this.hasAll(i, at)) fits[at] = 1;
      return fits;
    });
    const hasPartner = (tie: Tie, at: number): boolean => {
      const running = this.running[tie.other]!;
      if (suits(tie, at, running)) return true;
      const fits = fitting[tie.other]!;
      const first = Math.max(running + 1, tie.asks ? tie.asks.from[at]! : 0);
      const end = Math.min(fits.length, tie.asks ? tie.asks.to[at]! : fits.length);
      for (let there = first; there < end; there += 1) {
        looks += 1;
        if (fits[there] === 1 && suits(tie, at, there)) return true;
      }
      return false;
    };
    const waiting = new Set(this.shelves.keys());
    for (const i of waiting) {
      waiting.delete(i);
      const fits = fitting[i]!;
      let changed = false;
      for (let at = this.running[i]! + 1; at < fits.length; at += 1) {
        if (fits[at] === 0) continue;
        for (const tie of this.ties[i]!) {
          looks += 1;
          if (hasPartner(tie, at)) continue;
          fits[at] = 0;
          changed = true;
          break;
        }
      }
      if (changed) for (const { other } of this.ties[i]!) waiting.add(other);
    }
    this.stepsLeft -= Math.ceil(looks / LOOKS);
    return fitting;
  }
}

/** Whether two releases can run side by side, as far as they ask something of each other. */
export function suits({ asks, asked }: Tie, at: number, there: number): boolean {
  return (!asks || (there >= asks.from[at]! && there < asks.to[at]!))
    && (!asked || (at >= asked.from[there]! && at < asked.to[there]!));
}
