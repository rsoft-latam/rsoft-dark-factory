import type { PackageKey, Range } from '../versions/index.ts';

/* What the planner is told. Everything here is as the service knows it on the plan's day.
 *
 * A package is always named by its key, `<ecosystem>/<name>`. Every version is written as it was
 * released, also for what a deployment runs and for an exposure, however the scan wrote it: so
 * the same version is the same text. The bounds of ranges are written as published. */

export interface Requirement { package: PackageKey; range: Range }
export interface PlanRelease {
  version: string; day: number;
  /** What it needs to run with: other packages of its ecosystem, each in a range of versions. */
  requires: readonly Requirement[];
  /** No plan may upgrade to it, but a deployment may still run it. */
  yanked: boolean;
}
export interface PlanAdvisory {
  advisory_id: string; package: PackageKey; ranges: readonly Range[];
  severity: number; likelihood: number; published_day: number; exploited_day: number | null;
}
export interface PlanDeployment {
  deployment_id: string; team_id: string; criticality: number; windows: readonly number[];
  packages: ReadonlyMap<PackageKey, string>; last_scan_day: number | null;
  /** Both days included. Past freezes may be left out, coming ones may not. */
  frozen: readonly { from: number; until: number }[];
}
export interface PlanExposure {
  deployment_id: string; advisory_id: string; package: PackageKey; version: string;
  opened_day: number; fix_by: number;
}
export interface Upgrade { deployment_id: string; package: PackageKey; version: string }
export interface PastPlan { day: number; slots: number }
export interface PlanInput {
  day: number; slots: number;
  /** The same object for as long as nothing but the day, the slots and the past plans changes. */
  state: object;
  /** Per package, oldest version first. */
  releases: ReadonlyMap<PackageKey, readonly PlanRelease[]>;
  advisories: ReadonlyMap<string, PlanAdvisory>;
  deployments: ReadonlyMap<string, PlanDeployment>;
  /** The open exposures, ordered as in spec §9. */
  exposures: readonly PlanExposure[];
  /** Ascending day. */
  pastPlans: readonly PastPlan[];
}
