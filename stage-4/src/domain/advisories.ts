/** The published advisories, found by id and by package. */
import { ecosystemOf, inRanges } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Advisory } from "./model.ts";

const NONE: ReadonlySet<string> = new Set();

export class Advisories {
  readonly byId = new Map<string, Advisory>();
  readonly #idsByPackage = new Map<PackageKey, string[]>();
  /** For each package, the ids of the advisories that hold for a version. */
  readonly #affecting = new Map<PackageKey, Map<string, ReadonlySet<string>>>();
  /** For each advisory, whether the versions asked about so far are inside its ranges. */
  readonly #covered = new Map<string, Map<string, boolean>>();

  add(advisory: Advisory): void {
    const ids = this.#idsByPackage.get(advisory.package);
    if (ids) ids.push(advisory.advisory_id);
    else this.#idsByPackage.set(advisory.package, [advisory.advisory_id]);
    this.byId.set(advisory.advisory_id, advisory);
    this.#covered.set(advisory.advisory_id, new Map());
    this.#affecting.delete(advisory.package);
  }

  /** Puts a newer state of a known advisory in its place. Its ranges never change. */
  replace(advisory: Advisory): void {
    this.byId.set(advisory.advisory_id, advisory);
  }

  get(advisoryId: string): Advisory | undefined {
    return this.byId.get(advisoryId);
  }

  /** Whether the version is inside the advisory's ranges: rule 2. */
  covers(advisory: Advisory, version: string): boolean {
    const known = this.#covered.get(advisory.advisory_id)!;
    let covered = known.get(version);
    if (covered === undefined) {
      covered = inRanges(ecosystemOf(advisory.package), version, advisory.ranges);
      known.set(version, covered);
    }
    return covered;
  }

  /** The ids of the advisories whose ranges hold the version; none for a package that is gone. */
  affecting(name: PackageKey, version: string | undefined): ReadonlySet<string> {
    if (version === undefined) return NONE;
    let known = this.#affecting.get(name);
    if (!known) this.#affecting.set(name, (known = new Map()));
    let ids = known.get(version);
    if (!ids) {
      const holding = [...this.ofPackage(name)].filter((one) => this.covers(one, version));
      ids = new Set(holding.map((one) => one.advisory_id));
      known.set(version, ids);
    }
    return ids;
  }

  *ofPackage(name: PackageKey): Generator<Advisory> {
    for (const id of this.#idsByPackage.get(name) ?? []) yield this.byId.get(id)!;
  }
}
