/** What the service knows about: the things of the specification, without behaviour. */
import type { PackageKey, Range } from "../versions/index.ts";

/** A release needs this package to run beside it, at a version inside the range. */
export interface Requirement {
  readonly package: PackageKey;
  readonly range: Range;
}

export interface Release {
  readonly package: PackageKey;
  readonly version: string;
  readonly day: number;
  readonly requires: readonly Requirement[];
  /** No plan upgrades to a yanked release. A deployment may still run it. */
  yanked: boolean;
}

/** A release a deployment runs, with its version as the scan wrote it. */
export interface Installed {
  readonly release: Release;
  readonly written: string;
}

/** The days from `from` to `until`, on which no plan upgrades the deployment. */
export interface Freeze {
  readonly from: number;
  readonly until: number;
}

export interface Advisory {
  readonly advisory_id: string;
  readonly package: PackageKey;
  readonly ranges: readonly Range[];
  readonly severity: number;
  readonly likelihood: number;
  readonly published_day: number;
  readonly exploited_day: number | null;
}

export interface Deployment {
  readonly deployment_id: string;
  readonly team_id: string;
  criticality: number;
  windows: readonly number[];
  frozen: readonly Freeze[];
  /** What the latest scan reported, in package order. */
  running: readonly Installed[];
  /** The same as `running`: the version as released, by package. */
  packages: ReadonlyMap<PackageKey, string>;
  last_scan_day: number | null;
}

/** A deployment's record as it was at one moment. */
export type DeploymentRecord = Readonly<Omit<Deployment, "packages" | "frozen">>;

/** One deployment exposed to one advisory, from the day it opened. The version is as released. */
export interface Exposure {
  readonly deployment_id: string;
  readonly advisory_id: string;
  readonly package: PackageKey;
  readonly version: string;
  readonly opened_day: number;
  readonly fix_by: number;
}

export interface Upgrade {
  readonly deployment_id: string;
  readonly package: PackageKey;
  readonly version: string;
}

/** The upgrades of one package to one version: see `upgrade-groups.ts`. */
export interface UpgradeGroup {
  readonly package: PackageKey;
  readonly version: string;
  readonly deployment_ids: readonly string[];
}

export interface Plan {
  readonly day: number;
  readonly slots: number;
  /** The upgrades in order, those of a group one after another. */
  readonly groups: readonly UpgradeGroup[];
}
