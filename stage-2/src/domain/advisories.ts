/** The published advisories, found by id and by package. */
import { ecosystemOf, inRanges } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Advisory } from "./model.ts";

export class Advisories {
  readonly byId = new Map<string, Advisory>();
  readonly #idsByPackage = new Map<PackageKey, string[]>();
  /** For each advisory, whether the versions asked about so far are inside its ranges. */
  readonly #covered = new Map<string, Map<string, boolean>>();

  add(advisory: Advisory): void {
    const ids = this.#idsByPackage.get(advisory.package);
    if (ids) ids.push(advisory.advisory_id);
    else this.#idsByPackage.set(advisory.package, [advisory.advisory_id]);
    this.byId.set(advisory.advisory_id, advisory);
    this.#covered.set(advisory.advisory_id, new Map());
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

  ofPackage(name: PackageKey): Advisory[] {
    const ids = this.#idsByPackage.get(name) ?? [];
    return ids.map((id) => this.byId.get(id)!);
  }
}
