import { compareVersions, ecosystemOf } from '../versions/index.ts';
import type { Ecosystem, PackageKey } from '../versions/index.ts';
import type { PlanAdvisory, PlanDeployment, PlanInput, PlanRelease, Requirement } from './types.ts';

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

/** A release's requirement: the package, and the part of its releases that is in the range, from
 * the first position up to, but excluding, the last. */
export interface Need { name: PackageKey; from: number; to: number }

/** A package's releases and the advisories about it. */
export interface Shelf {
  name: PackageKey;
  /** Whether the upgrades to one version share a slot (stage 2, Plans). */
  shared: boolean;
  releases: readonly PlanRelease[];
  position: ReadonlyMap<string, number>;
  hazards: Hazard[];
  /** What each release requires. */
  needs: (readonly Need[])[];
  /** For a running release, see `closers`; filled in when asked for. */
  closers: Map<number, Uint8Array>;
  /** For a running release, those a plan may move to, the newest first; filled in when asked for. */
  newer: Map<number, readonly number[]>;
}

/** The position of the first release that is not older than `version`. */
function lowerBound(
  ecosystem: Ecosystem, releases: readonly PlanRelease[], version: string,
): number {
  let low = 0;
  let high = releases.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareVersions(ecosystem, releases[middle]!.version, version) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The oldest release newer than the one at `running` that the advisory leaves free, that is
 * not yanked and that `accept` takes; or -1. */
export function firstFree(
  shelf: Shelf, hazard: Hazard, running: number, accept?: (at: number) => boolean,
): number {
  for (let at = running + 1; at < shelf.releases.length; at += 1) {
    if (hazard.covers[at] === 0 && !shelf.releases[at]!.yanked && (!accept || accept(at))) return at;
  }
  return -1;
}

/** 1 for each release that a plan may upgrade to from the one at `running` and that closes an
 * exposure of it. What is open for a deployment is every advisory that covers what it runs. */
export function closers(shelf: Shelf, running: number): Uint8Array {
  const known = shelf.closers.get(running);
  if (known) return known;
  const count = shelf.releases.length;
  const change = new Int32Array(count + 1);
  let open = 0;
  for (const { covers, runs } of shelf.hazards) {
    if (covers[running] === 0) continue;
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
  shelf.closers.set(running, closing);
  return closing;
}

/** Whether a plan for `day` may upgrade the deployment. */
export function isOpen(deployment: PlanDeployment, day: number): boolean {
  return deployment.windows.includes(day % 7)
    && !deployment.frozen.some(({ from, until }) => from <= day && day <= until);
}

/** The hazards by advisory id. */
export function hazardsOf(shelves: ReadonlyMap<PackageKey, Shelf>): Map<string, Hazard> {
  const hazards = new Map<string, Hazard>();
  for (const shelf of shelves.values()) {
    for (const hazard of shelf.hazards) hazards.set(hazard.advisory.advisory_id, hazard);
  }
  return hazards;
}

function needOf(shelf: Shelf | undefined, { package: name, range }: Requirement): Need {
  if (!shelf) return { name, from: 0, to: 0 };
  const ecosystem = ecosystemOf(name);
  const { introduced, fixed } = range;
  return {
    name,
    from: introduced === null ? 0 : lowerBound(ecosystem, shelf.releases, introduced),
    to: fixed === null ? shelf.releases.length : lowerBound(ecosystem, shelf.releases, fixed),
  };
}

/** The shelves, and what the planner finds out about what deployments run, by what they run. */
export interface Catalogue {
  shelves: ReadonlyMap<PackageKey, Shelf>;
  profiles: Map<string, unknown>;
}

const kept = new WeakMap<object, Catalogue>();

/** What is found out about running releases holds until a release or a yank is added to the
 * fleet's. Both only ever grow in number, and another fleet has another map of deployments. */
const found = new WeakMap<object, { releases: number; yanks: number; profiles: Map<string, unknown> }>();

function profilesOf({ deployments, releases: byPackage }: PlanInput): Map<string, unknown> {
  let releases = 0;
  let yanks = 0;
  for (const all of byPackage.values()) {
    releases += all.length;
    for (const { yanked } of all) if (yanked) yanks += 1;
  }
  const known = found.get(deployments);
  if (known?.releases === releases && known.yanks === yanks) return known.profiles;
  const profiles = new Map<string, unknown>();
  found.set(deployments, { releases, yanks, profiles });
  return profiles;
}

/** The catalogue of the input's state. It does not depend on the day, so it is made once for a
 * state. */
export function catalogue(input: PlanInput): Catalogue {
  const known = kept.get(input.state);
  if (known) return known;
  const shelves = new Map<PackageKey, Shelf>();
  for (const [name, releases] of input.releases) {
    shelves.set(name, {
      name,
      shared: ecosystemOf(name) !== 'plain',
      releases,
      position: new Map(releases.map((release, at) => [release.version, at])),
      hazards: [],
      needs: [],
      closers: new Map(),
      newer: new Map(),
    });
  }
  for (const shelf of shelves.values()) {
    shelf.needs = shelf.releases.map(({ requires }) =>
      requires.map((required) => needOf(shelves.get(required.package), required)));
  }
  let index = -1;
  for (const advisory of input.advisories.values()) {
    index += 1;
    const shelf = shelves.get(advisory.package);
    if (!shelf) continue;
    const ecosystem = ecosystemOf(advisory.package);
    const count = shelf.releases.length;
    const covers = new Uint8Array(count);
    let endless = false;
    for (const { introduced, fixed } of advisory.ranges) {
      const from = introduced === null ? 0 : lowerBound(ecosystem, shelf.releases, introduced);
      const to = fixed === null ? count : lowerBound(ecosystem, shelf.releases, fixed);
      if (from < to) covers.fill(1, from, to);
      endless ||= fixed === null;
    }
    const runs: number[] = [];
    for (let at = 0; at < count; at += 1) {
      if (covers[at] !== (runs.length & 1)) runs.push(at);
    }
    if (runs.length & 1) runs.push(count);
    const awaited = covers[count - 1] === 1 && !endless;
    shelf.hazards.push({ advisory, index, covers, runs, awaited });
  }
  const made = { shelves, profiles: profilesOf(input) };
  kept.set(input.state, made);
  return made;
}
