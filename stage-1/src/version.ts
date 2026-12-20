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

/** Comparing is most of the work of planning, so the components of known versions are kept. */
const components = new Map<string, Version>();
const MOST_KEPT = 50_000;

function componentsOf(version: string): Version {
  let known = components.get(version);
  if (!known) {
    const parsed = parseVersion(version);
    if (!parsed) throw new Error(`not a version: ${version}`);
    known = parsed;
    if (components.size >= MOST_KEPT) components.clear();
    components.set(version, known);
  }
  return known;
}

function compareComponents(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Negative when `a` is older than `b`, 0 when equal, positive when newer. Both are valid versions. */
export function compareVersions(a: string, b: string): number {
  return a === b ? 0 : compareComponents(componentsOf(a), componentsOf(b));
}

/** Whether a version is inside at least one of the ranges. */
export function inRanges(version: string, ranges: readonly Range[]): boolean {
  const own = componentsOf(version);
  for (const { introduced, fixed } of ranges) {
    const started =
      introduced === null || compareComponents(own, componentsOf(introduced)) >= 0;
    if (started && (fixed === null || compareComponents(own, componentsOf(fixed)) < 0)) {
      return true;
    }
  }
  return false;
}
