import { parseVersion } from '../version.ts';
import type { Version } from '../version.ts';
import type { PlanAdvisory, PlanInput, PlanRelease } from './types.ts';

/** An advisory with its ranges as positions in its package's releases, oldest first. */
export interface Hazard {
  advisory: PlanAdvisory;
  /** 1 for each release the advisory covers. */
  covers: Uint8Array;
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
  for (const advisory of input.advisories.values()) {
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
    let tail = count;
    while (tail > 0 && covers[tail - 1] === 1) tail -= 1;
    shelf.hazards.push({ advisory, covers, tail, awaited: tail < count && !endless });
  }
  return shelves;
}
