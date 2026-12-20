import type { PackageKey } from '../versions/index.ts';
import { allNewer, closers } from './catalog.ts';
import type { Catalogue, Shelf } from './catalog.ts';
import type { Pulse } from './limit.ts';
import { LOOKS, suits } from './profile.ts';
import type { Move, Profile } from './profile.ts';
import type { PlanDeployment } from './types.ts';

export type { Move } from './profile.ts';

/** A number of steps that searches may take. They are exact until it runs out. */
export interface Effort { left: number; pulse?: Pulse }

/** The order in which releases of a package are tried, best first. Those left out are not. */
export type Choices = (shelf: Shelf, running: number) => readonly number[];

/** What a deployment runs, with the moves a plan makes on it. Rule 3 of stage 3 says which moves
 * may be made together: afterwards every requirement of or on a moved package holds. */
export class Site {
  readonly deployment: PlanDeployment;
  readonly profile: Profile;
  readonly shelves: readonly Shelf[];
  readonly running: readonly number[];
  /** By package: the release moved to, or -1. */
  readonly moved: Int32Array;
  /** How many packages the plan moves here. */
  count = 0;

  constructor(deployment: PlanDeployment, catalogue: Catalogue) {
    this.deployment = deployment;
    this.profile = catalogue.profileOf(deployment.packages);
    this.shelves = this.profile.shelves;
    this.running = this.profile.running;
    this.moved = new Int32Array(this.shelves.length).fill(-1);
  }

  indexOf(name: PackageKey): number {
    return this.profile.indexOf(name);
  }

  move(index: number, to: number): void {
    this.moved[index] = to;
    this.count += 1;
  }

  /** Whether rule 3 lets the plan make these moves here together, on top of its others. */
  allows(moves: readonly Move[]): boolean {
    const made: number[] = [];
    for (const { shelf, to } of moves) {
      const index = this.indexOf(shelf.name);
      if (index < 0 || this.moved[index] !== -1 || to <= this.running[index]!) return false;
      if (shelf.releases[to]!.yanked || !this.profile.hasAll(index, to)) return false;
      made.push(index);
    }
    moves.forEach(({ to }, i) => { this.moved[made[i]!] = to; });
    const holds = made.every((index) => this.profile.ties[index]!.every((tie) =>
      suits(tie, this.moved[index]!, this.#after(tie.other))));
    for (const index of made) this.moved[index] = -1;
    return holds;
  }

  /** The releases that the package may move to alone, next to what has moved, ascending. */
  singles(index: number): readonly number[] {
    const singles = this.profile.singles(index);
    if (this.count === 0) return singles;
    const shelf = this.shelves[index]!;
    return allNewer(shelf, this.running[index]!).filter((to) => this.allows([{ shelf, to }])).toReversed();
  }

  /** The moves that let the package move to `to` on top of what is moved already: that move
   * first, then those it makes necessary, at most `most` in all. Null when there are none.
   * `afford` says whether moves are not too many for the plan; it must refuse more when it
   * refuses some.
   *
   * A tied package that has not moved and does not suit one that has must move too. So the
   * search always turns to the one with the fewest releases left to choose from; every set is
   * met once, and a package without any ends the attempt. */
  complete(
    index: number, to: number, most: number, choices: Choices, effort: Effort,
    afford: (moves: readonly Move[]) => boolean,
  ): Move[] | null {
    const { ties } = this.profile;
    if (!this.profile.hasAll(index, to)) return null;
    if (this.count === 0 && this.profile.singles(index).includes(to)) {
      const alone = [{ shelf: this.shelves[index]!, to }];
      return afford(alone) ? alone : null;
    }
    // Most questions end here: many deployments run the same and share the answers.
    if (this.profile.fitting[index]![to] === 0 || (this.count === 0 && most === 1)) return null;
    for (const tie of ties[index]!) {
      if (this.moved[tie.other] !== -1 && !suits(tie, to, this.moved[tie.other]!)) return null;
    }
    const made: number[] = [index];
    /** The releases that a package could move to next to everything moved. */
    const optionsFor = (other: number): number[] => {
      const fits = this.profile.fitting[other]!;
      const all = choices(this.shelves[other]!, this.running[other]!);
      effort.left -= (all.length * ties[other]!.length) / LOOKS;
      return all.filter((at) => fits[at] === 1
        && ties[other]!.every((tie) => this.moved[tie.other] === -1 || suits(tie, at, this.moved[tie.other]!)));
    };
    const search = (): Move[] | null => {
      const moves = made.map((at) => ({ shelf: this.shelves[at]!, to: this.moved[at]! }));
      if (!afford(moves)) return null;
      const mustMove = new Set<number>();
      for (const at of made) {
        for (const tie of ties[at]!) {
          if (this.moved[tie.other] === -1 && !suits(tie, this.moved[at]!, this.running[tie.other]!)) {
            mustMove.add(tie.other);
          }
        }
      }
      if (mustMove.size === 0) return moves;
      if (made.length + mustMove.size > most) return null;
      effort.left -= 1;
      effort.pulse?.();
      if (effort.left <= 0) return null;
      let next = -1;
      let options: number[] = [];
      for (const other of mustMove) {
        const found = optionsFor(other);
        if (found.length === 0) return null;
        if (next !== -1 && found.length >= options.length) continue;
        next = other;
        options = found;
      }
      made.push(next);
      for (const option of options) {
        this.moved[next] = option;
        const found = search();
        if (found) return found;
      }
      this.moved[next] = -1;
      made.pop();
      return null;
    };
    this.moved[index] = to;
    const found = search();
    for (const at of made) this.moved[at] = -1;
    return found;
  }

  /** A small set that moves the package to `to`, slots and the moves made aside; null when there
   * is none, and then there is none on top of other moves either. Undefined when the steps of
   * the plan or of the profile ran out before that was clear. */
  anySet(index: number, to: number, effort: Effort): readonly Move[] | null | undefined {
    const { profile } = this;
    const key = index * 65_536 + to;
    const known = profile.sets.get(key);
    if (known === null) return null;
    if (known) return known.map(([at, release]) => ({ shelf: this.shelves[at]!, to: release }));
    if (profile.isCut || effort.left <= 0) return undefined;
    const before = profile.stepsLeft;
    let found: Move[] | null = null;
    let isClear = true;
    // Looking at what fits takes steps of the profile the first time.
    if (profile.fitting[index]![to] === 1) {
      const kept = this.moved.slice();
      this.moved.fill(-1);
      const given = Math.min(profile.stepsLeft, effort.left);
      const own = { ...effort, left: given };
      for (const most of [3, this.moved.length]) {
        if (!found && own.left > 0) found = this.complete(index, to, most, allNewer, own, () => true);
      }
      this.moved.set(kept);
      profile.stepsLeft -= given - own.left;
      isClear = found !== null || own.left > 0;
    }
    effort.left -= before - profile.stepsLeft;
    if (!isClear) {
      if (profile.stepsLeft <= 0) profile.isCut = true;
      return undefined;
    }
    profile.sets.set(key, found?.map(({ shelf, to: release }) => [this.indexOf(shelf.name), release]) ?? null);
    return found;
  }

  /** By package, its advisories whose risk is accepted today; see `Draft.accept`. */
  readonly accepted = new Map<PackageKey, Set<string>>();

  /** The packages, not moved yet, with an exposure that some newer release closes. */
  *closable(): Generator<{ index: number; closing: Uint8Array }> {
    for (let index = 0; index < this.shelves.length; index += 1) {
      const shelf = this.shelves[index]!;
      if (this.moved[index] !== -1 || shelf.hazards.length === 0) continue;
      const closing = closers(shelf, this.running[index]!, this.accepted.get(shelf.name));
      if (closing.includes(1)) yield { index, closing };
    }
  }

  #after(index: number): number {
    return this.moved[index] === -1 ? this.running[index]! : this.moved[index]!;
  }
}
