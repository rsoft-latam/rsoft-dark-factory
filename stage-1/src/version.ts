/** Release versions (`MAJOR.MINOR.PATCH`) and the version ranges of advisories. */

export type Version = readonly [major: number, minor: number, patch: number];

/** `introduced` is the first version inside the range, `fixed` the first one after it. */
export type Range = { introduced: string | null; fixed: string | null };

const COMPONENT = "(0|[1-9][0-9]{0,8})";
const VERSION = new RegExp(`^${COMPONENT}\\.${COMPONENT}\\.${COMPONENT}$`);

/** The components of a version, or null for anything that is not exactly a version. */
export function parseVersion(text: unknown): Version | null {
  if (typeof text !== "string") return null;
  const found = VERSION.exec(text);
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. Both are valid versions. */
export function compareVersions(a: string, b: string): number {
  if (a === b) return 0;
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < 3; i++) {
    const difference = Number(left[i]) - Number(right[i]);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Whether a version is inside at least one of the ranges. */
export function inRanges(version: string, ranges: readonly Range[]): boolean {
  return ranges.some(
    ({ introduced, fixed }) =>
      (introduced === null || compareVersions(version, introduced) >= 0) &&
      (fixed === null || compareVersions(version, fixed) < 0),
  );
}
