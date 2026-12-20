import { compareVersions, ecosystemOf } from '../versions/index.ts';
import type { PackageKey, Range } from '../versions/index.ts';
import { Profile } from './profile.ts';
import type { PlanAdvisory, PlanDeployment, PlanExposure, PlanInput, PlanRelease } from './types.ts';

/** An advisory with its ranges as positions in its package's releases, oldest first. */
export interface Hazard {
  advisory: PlanAdvisory;
  /** Its place among all the advisories. */
  index: number;
  /** 1 for each release the advisory covers. */
  covers: Uint8Array;
  /** The same as runs: the first position covered and the first one after it, in turn. */
  runs: number[];
  /** Covers the newest release, but names a version not released yet that is free of it. */
  awaited: boolean;
}

/** What the releases of one package ask of another, by release: the part of its releases that is
 * in the range, from one position up to, but excluding, the other. Everything where a release
 * asks nothing. */
export interface Link { from: Int32Array; to: Int32Array; asks: Uint8Array }

/** A package's releases and the advisories about it. */
export interface Shelf {
  name: PackageKey;
  /** Whether the upgrades to one version share a slot (stage 2, Plans). */
  shared: boolean;
  releases: readonly PlanRelease[];
  position: ReadonlyMap<string, number>;
  hazards: Hazard[];
  /** What its releases require, by package. */
  links: Map<PackageKey, Link>;
  /** For a running release, see `closers`; filled in when asked for. */
  closers: Map<number, Uint8Array>;
  /** For a running release, those a plan may move to, the newest first; filled in when asked for. */
  newer: Map<number, readonly number[]>;
}

/** What the planner knows about a fleet, apart from the day. */
export interface Catalogue {
  shelves: ReadonlyMap<PackageKey, Shelf>;
  /** What can be upgraded together where this runs. */
  profileOf(packages: ReadonlyMap<PackageKey, string>): Profile;
}

const NO_LIMIT = 2 ** 30;

/** The position of the first release that is not older than `version`. */
function lowerBound({ name, releases }: Shelf, version: string): number {
  const ecosystem = ecosystemOf(name);
  let low = 0;
  let high = releases.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareVersions(ecosystem, releases[middle]!.version, version) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The releases inside a range, as the first position and the first one after it. */
function inside(shelf: Shelf, { introduced, fixed }: Range): [from: number, to: number] {
  return [
    introduced === null ? 0 : lowerBound(shelf, introduced),
    fixed === null ? shelf.releases.length : lowerBound(shelf, fixed),
  ];
}

/** 1 for each release that a plan may upgrade to from the one at `running` and that closes an
 * exposure of it. What is open for a deployment is every advisory that covers what it runs;
 * those in `accepted` do not count (stage 4, Accepted risk). */
export function closers(shelf: Shelf, running: number, accepted?: ReadonlySet<string>): Uint8Array {
  const known = accepted ? undefined : shelf.closers.get(running);
  if (known) return known;
  const count = shelf.releases.length;
  const change = new Int32Array(count + 1);
  let open = 0;
  for (const { advisory, covers, runs } of shelf.hazards) {
    if (covers[running] === 0 || accepted?.has(advisory.advisory_id)) continue;
    open += 1;
    for (let i = 0; i < runs.length; i += 2) {
      change[runs[i]!]! += 1;
      change[runs[i + 1]!]! -= 1;
    }
  }
  const closing = new Uint8Array(count);
  let covering = 0;
  for (let at = 0; at < count; at += 1) {
    covering += change[at]!;
    if (at > running && covering < open && !shelf.releases[at]!.yanked) closing[at] = 1;
  }
  if (!accepted) shelf.closers.set(running, closing);
  return closing;
}

/** Every release that a plan may move to from the running one, the newest first. */
export function allNewer(shelf: Shelf, running: number): readonly number[] {
  const known = shelf.newer.get(running);
  if (known) return known;
  const newer: number[] = [];
  for (let at = shelf.releases.length - 1; at > running; at -= 1) {
    if (!shelf.releases[at]!.yanked) newer.push(at);
  }
  shelf.newer.set(running, newer);
  return newer;
}

/** Whether a plan for `day` may upgrade the deployment. */
export function isOpen(deployment: PlanDeployment, day: number): boolean {
  return deployment.windows.includes(day % 7)
    && !deployment.frozen.some(({ from, until }) => from <= day && day <= until);
}

/** Whether the risk of an exposure is accepted on `day`, the plan's day or a later one. */
export function isAccepted({ accepted_until }: PlanExposure, day: number): boolean {
  return accepted_until !== null && day <= accepted_until;
}

/** The hazards by advisory id. */
export function hazardsOf(shelves: ReadonlyMap<PackageKey, Shelf>): Map<string, Hazard> {
  const hazards = new Map<string, Hazard>();
  for (const shelf of shelves.values()) {
    for (const hazard of shelf.hazards) hazards.set(hazard.advisory.advisory_id, hazard);
  }
  return hazards;
}

/** A fleet's catalogue, with what it was made from. Releases and yanks only ever grow in
 * number, so their counts tell whether it still holds; advisories are brought up to date. */
class FleetCatalogue implements Catalogue {
  readonly shelves = new Map<PackageKey, Shelf>();
  readonly #stamp: string;
  #hazards = new Map<string, Hazard>();
  readonly #profiles = new Map<string, Profile>();
  readonly #profileOf = new WeakMap<ReadonlyMap<PackageKey, string>, Profile>();

  constructor(input: PlanInput, stamp: string) {
    this.#stamp = stamp;
    for (const [name, releases] of input.releases) {
      this.shelves.set(name, {
        name,
        shared: ecosystemOf(name) !== 'plain',
        releases: [...releases],
        position: new Map(releases.map((release, at) => [release.version, at])),
        hazards: [],
        links: new Map(),
        closers: new Map(),
        newer: new Map(),
      });
    }
    for (const shelf of this.shelves.values()) this.#link(shelf);
  }

  holds(stamp: string): boolean {
    return this.#stamp === stamp;
  }

  #link({ releases, links }: Shelf): void {
    releases.forEach(({ requires }, at) => {
      for (const { package: name, range } of requires) {
        let link = links.get(name);
        if (!link) {
          const count = releases.length;
          link = { from: new Int32Array(count), to: new Int32Array(count).fill(NO_LIMIT), asks: new Uint8Array(count) };
          links.set(name, link);
        }
        const required = this.shelves.get(name);
        [link.from[at], link.to[at]] = required ? inside(required, range) : [0, 0];
        link.asks[at] = 1;
      }
    });
  }

  /** Takes in the advisories as they are now: new, flagged and amended ones, and drops those
   * withdrawn. */
  update(advisories: ReadonlyMap<string, PlanAdvisory>): void {
    const before = this.#hazards;
    const now = new Map<string, Hazard>();
    const changed = new Set<Shelf>();
    let index = -1;
    let kept = 0;
    for (const [id, advisory] of advisories) {
      index += 1;
      const shelf = this.shelves.get(advisory.package);
      if (!shelf) continue;
      const known = before.get(id);
      if (known) kept += 1;
      if (known && (known.advisory === advisory || known.advisory.ranges === advisory.ranges)) {
        known.advisory = advisory;
        known.index = index;
        now.set(id, known);
        continue;
      }
      now.set(id, hazardOf(shelf, advisory, index));
      changed.add(shelf);
    }
    if (kept < before.size) {
      for (const [id, { advisory }] of before) {
        if (!now.has(id)) changed.add(this.shelves.get(advisory.package)!);
      }
    }
    this.#hazards = now;
    if (changed.size === 0) return;
    for (const shelf of changed) {
      shelf.hazards = [];
      shelf.closers.clear();
    }
    for (const hazard of now.values()) {
      const shelf = this.shelves.get(hazard.advisory.package)!;
      if (changed.has(shelf)) shelf.hazards.push(hazard);
    }
  }

  profileOf(packages: ReadonlyMap<PackageKey, string>): Profile {
    let profile = this.#profileOf.get(packages);
    if (profile) return profile;
    // By name, whatever the order they are told in: that must not decide between equal plans.
    const names = [...packages.keys()].sort();
    let key = '';
    for (const name of names) key += `${name} ${packages.get(name)!} `;
    profile = this.#profiles.get(key);
    if (!profile) {
      const shelves = names.map((name) => this.shelves.get(name)!);
      const running = shelves.map((shelf) => shelf.position.get(packages.get(shelf.name)!)!);
      this.#profiles.set(key, profile = new Profile(shelves, running));
    }
    this.#profileOf.set(packages, profile);
    return profile;
  }
}

function hazardOf(shelf: Shelf, advisory: PlanAdvisory, index: number): Hazard {
  const count = shelf.releases.length;
  const covers = new Uint8Array(count);
  let endless = false;
  for (const range of advisory.ranges) {
    const [from, to] = inside(shelf, range);
    if (from < to) covers.fill(1, from, to);
    endless ||= range.fixed === null;
  }
  const runs: number[] = [];
  for (let at = 0; at < count; at += 1) {
    if (covers[at] !== (runs.length & 1)) runs.push(at);
  }
  if (runs.length & 1) runs.push(count);
  return { advisory, index, covers, runs, awaited: covers[count - 1] === 1 && !endless };
}

/** Keyed by the fleet's deployments: a reset or an import brings a new fleet, so nothing found
 * out about one is used for another. */
const catalogues = new WeakMap<ReadonlyMap<string, PlanDeployment>, FleetCatalogue>();

export function catalogue(input: PlanInput): Catalogue {
  let releases = 0;
  let yanks = 0;
  for (const all of input.releases.values()) {
    releases += all.length;
    for (const { yanked } of all) if (yanked) yanks += 1;
  }
  const stamp = `${input.releases.size} ${releases} ${yanks}`;
  let known = catalogues.get(input.deployments);
  if (!known?.holds(stamp)) catalogues.set(input.deployments, known = new FleetCatalogue(input, stamp));
  known.update(input.advisories);
  return known;
}
