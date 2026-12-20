import type { PackageKey } from '../versions/index.ts';
import { closers } from './catalog.ts';
import type { Catalogue, Need, Shelf } from './catalog.ts';
import type { PlanDeployment } from './types.ts';

/** One package moved to the release at `to`. */
export interface Move { shelf: Shelf; to: number }

/** The steps one search may take. Generated quarters need a few dozen. */
const STEPS_FOR_ONE = 3_000;

/** Counts the steps of the searches of one plan. They are exact until the steps run out, for one
 * search or for all together. */
export class Effort {
  #left: number;
  #leftForOne = 0;
  /** How many searches ran out of steps. */
  cut = 0;

  constructor(steps: number) {
    this.#left = steps;
  }

  get isSpent(): boolean {
    return this.#left <= 0;
  }

  /** To be called before each search. */
  begin(): void {
    this.#leftForOne = Math.min(this.#left, STEPS_FOR_ONE);
  }

  step(): boolean {
    if (this.#leftForOne <= 0) return false;
    this.#left -= 1;
    this.#leftForOne -= 1;
    if (this.#leftForOne > 0) return true;
    this.cut += 1;
    return false;
  }

  /** Says in the log when rule 4 could not be shown to the end. */
  report(day: number): void {
    if (this.cut === 0) return;
    console.log(`plan for day ${day}: the search for rule 4 was cut off for ${this.cut} upgrades`);
  }
}

/** The order in which releases of a package are tried, best first. Those left out are not. */
export type Choices = (shelf: Shelf, running: number) => readonly number[];

/** A requirement that would not hold: of the package at `holder`, on `need`. */
interface Breach { holder: number; need: Need }

/** What is worth knowing about a set of running releases, whatever deployment runs it. */
export class Profile {
  readonly #shelves: readonly Shelf[];
  readonly #running: readonly number[];
  /** The sets found for a package and its new release, as package and release by position, or
   * null where none was found. */
  readonly sets = new Map<string, readonly (readonly [index: number, to: number])[] | null>();
  /** By package: the releases that some set reaches, ascending, once asked for. */
  readonly reachable: (readonly number[] | undefined)[] = [];
  #fitting: Uint8Array[] | null = null;
  #linked: readonly ReadonlySet<number>[] = [];

  constructor(shelves: readonly Shelf[], running: readonly number[]) {
    this.#shelves = shelves;
    this.#running = running;
  }

  /** By package and release: whether moving to it can fit at all, as far as looking at every
   * two packages shows. A release that needs something of a package that neither the running
   * release nor any newer fitting one offers is out, and so on until nothing changes. */
  get fitting(): readonly Uint8Array[] {
    return this.#fitting ??= this.#narrow();
  }

  /** By package, those with which some release has a requirement, one way or the other. */
  get linked(): readonly ReadonlySet<number>[] {
    this.#fitting ??= this.#narrow();
    return this.#linked;
  }

  #narrow(): Uint8Array[] {
    const names = new Map(this.#shelves.map((shelf, i) => [shelf.name, i]));
    const fitting = this.#shelves.map((shelf, i) => Uint8Array.from(shelf.releases, (release, at) =>
      (at > this.#running[i]! && !release.yanked
        && shelf.needs[at]!.every((need) => names.has(need.name)) ? 1 : 0)));
    // Between which packages some release has a requirement.
    const linked = this.#shelves.map(() => new Set<number>());
    this.#shelves.forEach((shelf, i) => {
      for (let at = this.#running[i]!; at < shelf.releases.length; at += 1) {
        for (const need of shelf.needs[at]!) {
          const other = names.get(need.name);
          if (other === undefined) continue;
          linked[i]!.add(other);
          linked[other]!.add(i);
        }
      }
    });
    const allows = (i: number, at: number, other: number, there: number): boolean =>
      meets(this.#shelves[i]!.needs[at]!, this.#shelves[other]!.name, there);
    const hasPartner = (i: number, at: number, other: number): boolean => {
      for (let there = this.#running[other]!; there < fitting[other]!.length; there += 1) {
        if (there !== this.#running[other] && fitting[other]![there] === 0) continue;
        if (allows(i, at, other, there) && allows(other, there, i, at)) return true;
      }
      return false;
    };
    this.#linked = linked;
    const waiting = new Set(this.#shelves.keys());
    for (const i of waiting) {
      waiting.delete(i);
      let changed = false;
      fitting[i]!.forEach((fits, at) => {
        if (fits === 0) return;
        for (const other of linked[i]!) {
          if (hasPartner(i, at, other)) continue;
          fitting[i]![at] = 0;
          changed = true;
          return;
        }
      });
      if (changed) for (const other of linked[i]!) waiting.add(other);
    }
    return fitting;
  }
}

/** The steps after which a search first rules out what cannot fit, which takes a while itself. */
const STEPS_BEFORE_NARROWING = 40;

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

  readonly profile: Profile;
  readonly #singles: ({ count: number; releases: readonly number[] } | undefined)[] = [];

  constructor(deployment: PlanDeployment, catalogue: Catalogue) {
    const { shelves, profiles } = catalogue;
    this.deployment = deployment;
    for (const [name, version] of deployment.packages) {
      const shelf = shelves.get(name)!;
      this.#index.set(name, this.shelves.length);
      this.shelves.push(shelf);
      this.running.push(shelf.position.get(version)!);
      this.moved.push(-1);
      this.#holders.push([]);
    }
    let key = '';
    for (const [name, version] of deployment.packages) key += `${name} ${version} `;
    const known = profiles.get(key) as Profile | undefined;
    this.profile = known ?? new Profile(this.shelves, this.running);
    if (!known) profiles.set(key, this.profile);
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
    const seen = new Set<string>();
    let steps = 0;
    const current = (): Move[] => made.map((at) => ({ shelf: this.shelves[at]!, to: this.moved[at]! }));
    const search = (): Move[] | null => {
      if (!effort.step()) return null;
      steps += 1;
      if (steps > STEPS_BEFORE_NARROWING) {
        if (made.some((at) => this.profile.fitting[at]![this.moved[at]!] === 0)) return null;
        // The same moves may come up in another order.
        const key = made.map((at) => at * 4096 + this.moved[at]!).sort((a, b) => a - b).join();
        if (seen.has(key)) return null;
        seen.add(key);
        for (const other of this.profile.linked[made.at(-1)!]!) {
          if (this.moved[other] === -1 && !this.#hasRoom(other)) return null;
        }
      }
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
          if (steps > STEPS_BEFORE_NARROWING && this.profile.fitting[needed]![choice] === 0) continue;
          const found = this.#try(needed, choice, made, search);
          if (found) return found;
        }
      }
      if (this.moved[holder] === -1) {
        for (const choice of choices(this.shelves[holder]!, this.running[holder]!)) {
          if (steps > STEPS_BEFORE_NARROWING && this.profile.fitting[holder]![choice] === 0) continue;
          const found = this.#try(holder, choice, made, search);
          if (found) return found;
        }
      }
      return null;
    };
    effort.begin();
    this.moved[index] = to;
    const found = search();
    this.moved[index] = -1;
    return found;
  }

  /** Whether the package can stay, or move to some release, next to what has moved. */
  #hasRoom(index: number): boolean {
    const shelf = this.shelves[index]!;
    const fitting = this.profile.fitting[index]!;
    const around = [...this.profile.linked[index]!].filter((other) => this.moved[other] !== -1);
    for (let at = this.running[index]!; at < fitting.length; at += 1) {
      if (at !== this.running[index] && fitting[at] === 0) continue;
      const suits = around.every((other) => {
        const there = this.moved[other]!;
        return meets(shelf.needs[at]!, this.shelves[other]!.name, there)
          && meets(this.shelves[other]!.needs[there]!, shelf.name, at);
      });
      if (suits) return true;
    }
    return false;
  }

  /** The releases that the package may move to alone, next to what has moved, ascending. */
  singles(index: number): readonly number[] {
    const known = this.#singles[index];
    if (known?.count === this.count) return known.releases;
    const shelf = this.shelves[index]!;
    const releases = allNewer(shelf, this.running[index]!)
      .filter((to) => this.allows([{ shelf, to }])).reverse();
    this.#singles[index] = { count: this.count, releases };
    return releases;
  }

  /** The releases that the package can move to with some set of moves, ascending, slots aside. */
  reachable(index: number, effort: Effort): readonly number[] {
    const known = this.profile.reachable[index];
    if (known) return known;
    const releases = allNewer(this.shelves[index]!, this.running[index]!)
      .filter((to) => this.anySet(index, to, effort) !== null).reverse();
    if (!effort.isSpent) this.profile.reachable[index] = releases;
    return releases;
  }

  /** A small set that moves `index` to `to`, slots and the moves made aside; null when there is
   * none, and then there is none on top of other moves either. */
  anySet(index: number, to: number, effort: Effort): readonly Move[] | null {
    const key = `${index} ${to}`;
    const known = this.profile.sets.get(key);
    if (known === null) return null;
    if (known) return known.map(([at, release]) => ({ shelf: this.shelves[at]!, to: release }));
    if (effort.isSpent) return null;
    const cutBefore = effort.cut;
    const kept = [...this.moved];
    this.moved.fill(-1);
    let found: Move[] | null = null;
    for (const most of [1, 2, 3, this.moved.length]) {
      found = this.complete(index, to, most, allNewer, effort, () => true);
      if (found || effort.cut > cutBefore) break;
    }
    kept.forEach((at, i) => { this.moved[i] = at; });
    // What was too hard once is not tried again: the time is better spent on the next package.
    this.profile.sets.set(key, found?.map(({ shelf, to: release }) => [this.indexOf(shelf.name), release]) ?? null);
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

/** Whether a package at release `there` is what these requirements ask of it, if anything. */
function meets(needs: readonly Need[], name: PackageKey, there: number): boolean {
  for (const need of needs) {
    if (need.name === name && (there < need.from || there >= need.to)) return false;
  }
  return true;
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
