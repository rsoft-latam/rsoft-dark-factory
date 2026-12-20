import { parseVersion } from '../version.ts';
import type { Version } from '../version.ts';
import type { PlanAdvisory, PlanInput, PlanRelease } from './types.ts';

/** An advisory with its ranges as positions in its package's releases, oldest first. */
export interface Hazard {
  advisory: PlanAdvisory;
  /** Its place among all the advisories. */
  index: number;
  /** 1 for each release the advisory covers. */
  covers: Uint8Array;
  /** The same as runs: the first position covered and the first one after it, in turn. */
  runs: number[];
  /** The first position from which every release is covered, up to the newest; the number of
   * releases when the newest is not covered. */
  tail: number;
  /** Covers the newest release, but names a version not released yet that is free of it. */
  awaited: boolean;
}

/** A package's releases and the advisories about it. */
export interface Shelf {
  releases: readonly PlanRelease[];
  position: ReadonlyMap<string, number>;
  hazards: Hazard[];
}

function older(a: Version, b: Version): boolean {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
}

/** The position of the first release that is not older than `version`. */
function lowerBound(versions: readonly Version[], version: Version): number {
  let low = 0;
  let high = versions.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (older(versions[middle]!, version)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The oldest release newer than the one at `running` that the advisory leaves free, or -1. */
export function firstFree({ covers, tail }: Hazard, running: number): number {
  if (tail - 1 <= running) return -1;
  let at = running + 1;
  while (covers[at] === 1) at += 1;
  return at;
}

/** The hazards by advisory id. */
export function hazardsOf(shelves: ReadonlyMap<string, Shelf>): Map<string, Hazard> {
  const hazards = new Map<string, Hazard>();
  for (const shelf of shelves.values()) {
    for (const hazard of shelf.hazards) hazards.set(hazard.advisory.advisory_id, hazard);
  }
  return hazards;
}

export function catalogue(input: PlanInput): Map<string, Shelf> {
  const shelves = new Map<string, Shelf>();
  const parsed = new Map<string, Version[]>();
  for (const [name, releases] of input.releases) {
    parsed.set(name, releases.map((release) => parseVersion(release.version)!));
    shelves.set(name, {
      releases,
      position: new Map(releases.map((release, at) => [release.version, at])),
      hazards: [],
    });
  }
  let index = -1;
  for (const advisory of input.advisories.values()) {
    index += 1;
    const shelf = shelves.get(advisory.package);
    if (!shelf) continue;
    const versions = parsed.get(advisory.package)!;
    const count = versions.length;
    const covers = new Uint8Array(count);
    let endless = false;
    for (const { introduced, fixed } of advisory.ranges) {
      const from = introduced === null ? 0 : lowerBound(versions, parseVersion(introduced)!);
      const to = fixed === null ? count : lowerBound(versions, parseVersion(fixed)!);
      if (from < to) covers.fill(1, from, to);
      endless ||= fixed === null;
    }
    const runs: number[] = [];
    for (let at = 0; at < count; at += 1) {
      if (covers[at] !== (runs.length & 1)) runs.push(at);
    }
    if (runs.length & 1) runs.push(count);
    let tail = count;
    while (tail > 0 && covers[tail - 1] === 1) tail -= 1;
    shelf.hazards.push({ advisory, index, covers, runs, tail, awaited: tail < count && !endless });
  }
  return shelves;
}
