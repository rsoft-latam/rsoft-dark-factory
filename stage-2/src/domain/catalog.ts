/** The published releases, found by package and version. */
import { compareVersions } from "../version.ts";
import type { Release } from "./model.ts";
import { lowerBound } from "./order.ts";

export class Catalog {
  /** Every release in the order it was published. */
  readonly published: Release[] = [];
  /** The releases of each package, oldest version first. */
  readonly byPackage = new Map<string, Release[]>();
  readonly #byVersion = new Map<string, Map<string, Release>>();

  add(release: Release): void {
    let versions = this.#byVersion.get(release.package);
    let ordered = this.byPackage.get(release.package);
    if (!versions || !ordered) {
      versions = new Map();
      ordered = [];
      this.#byVersion.set(release.package, versions);
      this.byPackage.set(release.package, ordered);
    }
    const at = lowerBound(ordered, release.version, (one, v) => compareVersions(one.version, v));
    ordered.splice(at, 0, release);
    versions.set(release.version, release);
    this.published.push(release);
  }

  find(packageName: string, version: string): Release | undefined {
    return this.#byVersion.get(packageName)?.get(version);
  }

  ofPackage(packageName: string): readonly Release[] {
    return this.byPackage.get(packageName) ?? [];
  }
}
