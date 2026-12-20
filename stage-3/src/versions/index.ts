/**
 * Versions in the order of their ecosystem. Each ecosystem turns a version into a key: a text
 * that sorts, character by character, as the version does. Two versions are the same version
 * exactly when their keys are equal, however they are written.
 */
import { craneKey } from "./crane.ts";
import { heronKey } from "./heron.ts";
import { plainKey } from "./plain.ts";
import { wrenKey } from "./wren.ts";

/** In the order of their names. */
export const ECOSYSTEMS = ["crane", "heron", "plain", "wren"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

/** A package: its ecosystem and its name as `<ecosystem>/<name>`. Sorts by one, then the other. */
export type PackageKey = string;

/** `introduced` is the first version inside the range, `fixed` the first one after it. */
export type Range = { introduced: string | null; fixed: string | null };

const KEY_OF: Record<Ecosystem, (text: string) => string | null> = {
  crane: craneKey,
  heron: heronKey,
  plain: plainKey,
  wren: wrenKey,
};
const LONGEST_VERSION = 64;

/** The keys of the versions met so far: comparing is most of the work of planning. */
const knownKeys: Record<Ecosystem, Map<string, string>> = {
  crane: new Map(),
  heron: new Map(),
  plain: new Map(),
  wren: new Map(),
};
const MOST_KEPT = 50_000;

export function packageKey(ecosystem: Ecosystem, name: string): PackageKey {
  return `${ecosystem}/${name}`;
}

export function ecosystemOf(key: PackageKey): Ecosystem {
  return key.slice(0, key.indexOf("/")) as Ecosystem;
}

export function nameOf(key: PackageKey): string {
  return key.slice(key.indexOf("/") + 1);
}

/** The version's key, or null for anything that is not a version of the ecosystem. */
export function parseVersion(ecosystem: Ecosystem, text: unknown): string | null {
  if (typeof text !== "string" || text.length > LONGEST_VERSION) return null;
  return KEY_OF[ecosystem](text);
}

/** The key of a text that is known to be a version. */
export function versionKey(ecosystem: Ecosystem, version: string): string {
  const known = knownKeys[ecosystem];
  let key = known.get(version);
  if (key === undefined) {
    const parsed = parseVersion(ecosystem, version);
    if (parsed === null) throw new Error(`not a version of ${ecosystem}: ${version}`);
    key = parsed;
    if (known.size >= MOST_KEPT) known.clear();
    known.set(version, key);
  }
  return key;
}

/** Negative when `a` is older than `b`, 0 for the same version, positive when newer. */
export function compareVersions(ecosystem: Ecosystem, a: string, b: string): number {
  const left = versionKey(ecosystem, a);
  const right = versionKey(ecosystem, b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Whether a version is inside at least one of the ranges. */
export function inRanges(ecosystem: Ecosystem, version: string, ranges: readonly Range[]): boolean {
  const key = versionKey(ecosystem, version);
  return ranges.some(
    ({ introduced, fixed }) =>
      (introduced === null || key >= versionKey(ecosystem, introduced)) &&
      (fixed === null || key < versionKey(ecosystem, fixed)),
  );
}
