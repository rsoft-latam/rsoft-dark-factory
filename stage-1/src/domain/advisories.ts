/** The published advisories, found by id and by package. */
import type { Advisory } from "./model.ts";

export class Advisories {
  readonly byId = new Map<string, Advisory>();
  readonly #idsByPackage = new Map<string, string[]>();

  add(advisory: Advisory): void {
    const ids = this.#idsByPackage.get(advisory.package);
    if (ids) ids.push(advisory.advisory_id);
    else this.#idsByPackage.set(advisory.package, [advisory.advisory_id]);
    this.byId.set(advisory.advisory_id, advisory);
  }

  /** Puts a newer state of a known advisory in its place. */
  replace(advisory: Advisory): void {
    this.byId.set(advisory.advisory_id, advisory);
  }

  get(advisoryId: string): Advisory | undefined {
    return this.byId.get(advisoryId);
  }

  ofPackage(packageName: string): Advisory[] {
    const ids = this.#idsByPackage.get(packageName) ?? [];
    return ids.map((id) => this.byId.get(id)!);
  }
}
