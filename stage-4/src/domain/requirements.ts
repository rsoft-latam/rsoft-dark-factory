/** What releases require of other packages (stage 3, "Requirements" and "Top-level packages"). */
import { ecosystemOf, inRanges, nameOf } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Installed, Requirement } from "./model.ts";
import { compareText } from "./order.ts";

/** Whether a version satisfies a requirement, for the versions asked about so far. */
const satisfied = new WeakMap<Requirement, Map<string, boolean>>();

/** Whether the requirement holds where this version of its package runs, or none of it does. */
export function requirementHolds(requirement: Requirement, version: string | undefined): boolean {
  if (version === undefined) return false;
  let known = satisfied.get(requirement);
  if (!known) satisfied.set(requirement, (known = new Map()));
  let holds = known.get(version);
  if (holds === undefined) {
    holds = inRanges(ecosystemOf(requirement.package), version, [requirement.range]);
    known.set(version, holds);
  }
  return holds;
}

/** For packages that run together, the top-level ones that bring each of them in. */
export class Dependencies {
  /** The packages that require a package, among those that run. */
  readonly #requiredBy = new Map<PackageKey, PackageKey[]>();

  constructor(running: readonly Installed[]) {
    if (running.every(({ release }) => release.requires.length === 0)) return;
    const runs = new Set(running.map(({ release }) => release.package));
    for (const { release } of running) {
      for (const requirement of release.requires) {
        if (!runs.has(requirement.package)) continue;
        const known = this.#requiredBy.get(requirement.package);
        if (known) known.push(release.package);
        else this.#requiredBy.set(requirement.package, [release.package]);
      }
    }
  }

  /** The names of the top-level packages from which the package can be reached, in order. */
  via(key: PackageKey): string[] {
    const reached = new Set([key]);
    const top: PackageKey[] = [];
    for (const one of reached) {
      const above = this.#requiredBy.get(one);
      if (above) for (const requiring of above) reached.add(requiring);
      else top.push(one);
    }
    return top.map(nameOf).sort(compareText);
  }
}
