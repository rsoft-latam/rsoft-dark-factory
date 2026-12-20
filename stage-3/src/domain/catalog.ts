/** The published releases, found by package and version. */
import { compareVersions, ecosystemOf, versionKey } from "../versions/index.ts";
import type { PackageKey } from "../versions/index.ts";
import type { Release } from "./model.ts";
import { lowerBound } from "./order.ts";

export class Catalog {
  /** Every release in the order it was published. */
  readonly published: Release[] = [];
  /** The releases of each package, oldest version first. */
  readonly byPackage = new Map<PackageKey, Release[]>();
  /** Whether any release requires another package. */
  hasRequirements = false;
  readonly #byVersion = new Map<PackageKey, Map<string, Release>>();

  add(release: Release): void {
    const ecosystem = ecosystemOf(release.package);
    let versions = this.#byVersion.get(release.package);
    let ordered = this.byPackage.get(release.package);
    if (!versions || !ordered) {
      versions = new Map();
      ordered = [];
      this.#byVersion.set(release.package, versions);
      this.byPackage.set(release.package, ordered);
    }
    const at = lowerBound(ordered, release.version, (one, wanted) =>
      compareVersions(ecosystem, one.version, wanted),
    );
    ordered.splice(at, 0, release);
    versions.set(versionKey(ecosystem, release.version), release);
    this.published.push(release);
    if (release.requires.length > 0) this.hasRequirements = true;
  }

  /** The release of this version, however the version is written. */
  find(name: PackageKey, version: string): Release | undefined {
    return this.#byVersion.get(name)?.get(versionKey(ecosystemOf(name), version));
  }

  ofPackage(name: PackageKey): readonly Release[] {
    return this.byPackage.get(name) ?? [];
  }
}
