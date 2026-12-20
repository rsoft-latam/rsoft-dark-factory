import type { PackageKey } from '../versions/index.ts';
import { closers } from './catalog.ts';
import type { Need, Shelf } from './catalog.ts';
import type { PlanDeployment } from './types.ts';

/** One package moved to the release at `to`. */
export interface Move { shelf: Shelf; to: number }

/** Counts the steps of the searches of one plan. They are exact until the steps run out. */
export class Effort {
  #left: number;

  constructor(steps: number) {
    this.#left = steps;
  }

  get isSpent(): boolean {
    return this.#left <= 0;
  }

  step(): boolean {
    this.#left -= 1;
    return this.#left > 0;
  }
}

/** The order in which releases of a package are tried, best first. Those left out are not. */
export type Choices = (shelf: Shelf, running: number) => readonly number[];

/** A requirement that would not hold: of the package at `holder`, on `need`. */
interface Breach { holder: number; need: Need }

/** What a deployment runs, with the moves a plan makes on it. Rule 3 of stage 3 says which moves
 * may be made together: afterwards every requirement of or on a moved package holds. */
export class Site {
  readonly deployment: PlanDeployment;
  readonly shelves: Shelf[] = [];
  readonly #index = new Map<PackageKey, number>();
  /** By package: the position of the running release, and of the one moved to, or -1. */
  readonly running: number[] = [];
  readonly moved: number[] = [];
  /** By package, the packages whose running release requires it. */
  readonly #holders: number[][] = [];

  constructor(deployment: PlanDeployment, shelves: ReadonlyMap<PackageKey, Shelf>) {
    this.deployment = deployment;
    for (const [name, version] of deployment.packages) {
      const shelf = shelves.get(name)!;
      this.#index.set(name, this.shelves.length);
      this.shelves.push(shelf);
      this.running.push(shelf.position.get(version)!);
      this.moved.push(-1);
      this.#holders.push([]);
    }
    for (let holder = 0; holder < this.shelves.length; holder += 1) {
      for (const need of this.shelves[holder]!.needs[this.running[holder]!]!) {
        const needed = this.#index.get(need.name);
        if (needed !== undefined) this.#holders[needed]!.push(holder);
      }
    }
  }

  indexOf(name: PackageKey): number {
    return this.#index.get(name) ?? -1;
  }

  /** How many packages the plan moves here. */
  count = 0;

  move(index: number, to: number): void {
    this.moved[index] = to;
    this.count += 1;
  }

  /** Whether rule 3 lets the plan make these moves here together, on top of its others. */
  allows(moves: readonly Move[]): boolean {
    const made = moves.map(({ shelf }) => this.indexOf(shelf.name));
    if (made.some((index) => index < 0 || this.moved[index] !== -1)) return false;
    if (moves.some(({ shelf, to }, i) => to <= this.running[made[i]!]! || shelf.releases[to]!.yanked)) return false;
    moves.forEach(({ to }, i) => { this.moved[made[i]!] = to; });
    const breach = this.#breach(made);
    for (const index of made) this.moved[index] = -1;
    return breach === null;
  }

  /** The moves that let `index` move to `to` together with what is moved already: that move
   * first, then those it makes necessary, at most `most` in all. Null when there are none.
   * `afford` says whether moves are not too many for the plan; it must refuse more when it
   * refuses some. Nothing is left moved. */
  complete(
    index: number, to: number, most: number, choices: Choices, effort: Effort,
    afford: (moves: readonly Move[]) => boolean,
  ): Move[] | null {
    const made: number[] = [index];
    const current = (): Move[] => made.map((at) => ({ shelf: this.shelves[at]!, to: this.moved[at]! }));
    const search = (): Move[] | null => {
      if (!effort.step()) return null;
      const moves = current();
      if (!afford(moves)) return null;
      const breach = this.#breach(made);
      if (!breach) return moves;
      if (made.length >= most) return null;
      const { holder, need } = breach;
      const needed = this.indexOf(need.name);
      // Only the required package or the one requiring it can mend this, by moving.
      if (needed >= 0 && this.moved[needed] === -1) {
        for (const choice of choices(this.shelves[needed]!, this.running[needed]!)) {
          if (choice < need.from || choice >= need.to) continue;
          const found = this.#try(needed, choice, made, search);
          if (found) return found;
        }
      }
      if (this.moved[holder] === -1) {
        for (const choice of choices(this.shelves[holder]!, this.running[holder]!)) {
          const found = this.#try(holder, choice, made, search);
          if (found) return found;
        }
      }
      return null;
    };
    this.moved[index] = to;
    const found = search();
    this.moved[index] = -1;
    return found;
  }

  #try(index: number, to: number, made: number[], search: () => Move[] | null): Move[] | null {
    if (!this.#suits(index, to)) return null;
    this.moved[index] = to;
    made.push(index);
    const found = search();
    made.pop();
    this.moved[index] = -1;
    return found;
  }

  /** Whether the move breaks nothing that is settled: between it and the moves made. */
  #suits(index: number, to: number): boolean {
    const shelf = this.shelves[index]!;
    for (const need of shelf.needs[to]!) {
      const needed = this.indexOf(need.name);
      if (needed < 0) return false;
      const at = this.moved[needed]!;
      if (at >= 0 && (at < need.from || at >= need.to)) return false;
    }
    for (let holder = 0; holder < this.moved.length; holder += 1) {
      if (this.moved[holder] === -1 || holder === index) continue;
      for (const need of this.shelves[holder]!.needs[this.moved[holder]!]!) {
        if (need.name === shelf.name && (to < need.from || to >= need.to)) return false;
      }
    }
    return true;
  }

  /** The first requirement of or on one of these moved packages that does not hold. */
  #breach(made: readonly number[]): Breach | null {
    for (const at of made) {
      for (const need of this.shelves[at]!.needs[this.moved[at]!]!) {
        const needed = this.indexOf(need.name);
        const there = needed < 0 ? -1 : this.#after(needed);
        if (there < need.from || there >= need.to) return { holder: at, need };
      }
      const name = this.shelves[at]!.name;
      for (const holder of this.#holders[at]!) {
        if (this.moved[holder] !== -1) continue;
        for (const need of this.shelves[holder]!.needs[this.running[holder]!]!) {
          if (need.name !== name) continue;
          if (this.moved[at]! < need.from || this.moved[at]! >= need.to) return { holder, need };
        }
      }
      // What was moved earlier in the plan may require it too.
      for (let holder = 0; holder < this.moved.length; holder += 1) {
        if (this.moved[holder] === -1) continue;
        for (const need of this.shelves[holder]!.needs[this.moved[holder]!]!) {
          if (need.name !== name) continue;
          if (this.moved[at]! < need.from || this.moved[at]! >= need.to) return { holder, need };
        }
      }
    }
    return null;
  }

  #after(index: number): number {
    return this.moved[index] === -1 ? this.running[index]! : this.moved[index]!;
  }

  /** The packages, not moved yet, with an exposure that some newer release closes. */
  *closable(): Generator<{ index: number; closing: Uint8Array }> {
    for (let index = 0; index < this.shelves.length; index += 1) {
      const shelf = this.shelves[index]!;
      if (this.moved[index] !== -1 || shelf.hazards.length === 0) continue;
      const closing = closers(shelf, this.running[index]!);
      if (closing.includes(1)) yield { index, closing };
    }
  }
}

/** Every release that a plan may move to from the running one, the newest first. */
export const allNewer: Choices = (shelf, running) => {
  const known = shelf.newer.get(running);
  if (known) return known;
  const newer: number[] = [];
  for (let at = shelf.releases.length - 1; at > running; at -= 1) {
    if (!shelf.releases[at]!.yanked) newer.push(at);
  }
  shelf.newer.set(running, newer);
  return newer;
};
