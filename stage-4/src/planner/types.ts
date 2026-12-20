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
/** With the ranges and the severity in force now. It may have been exploited since a day before
 * the one on which that was told. Withdrawn advisories are left out. */
export interface PlanAdvisory {
  advisory_id: string; package: PackageKey; ranges: readonly Range[];
  severity: number; likelihood: number; published_day: number; exploited_day: number | null;
}
/** A report of the scanner: what ran from `day` on, until the next scan by day. It was accepted
 * when the highest accepted day was `received`, which is later than `day` for a late one. */
export interface PlanScan {
  day: number; received: number; packages: ReadonlyMap<PackageKey, string>;
}
export interface PlanDeployment {
  deployment_id: string; team_id: string; criticality: number; windows: readonly number[];
  packages: ReadonlyMap<PackageKey, string>; last_scan_day: number | null;
  /** Both days included. Past freezes may be left out, coming ones may not. */
  frozen: readonly { from: number; until: number }[];
  /** Every scan of it, in the order they were accepted. */
  scans: readonly PlanScan[];
}
export interface PlanExposure {
  deployment_id: string; advisory_id: string; package: PackageKey; version: string;
  opened_day: number;
  /** By the advisory's severity now. */
  fix_by: number;
  /** The highest `until` of the acceptances that cover the plan's day. */
  accepted_until: number | null;
}
export interface Upgrade { deployment_id: string; package: PackageKey; version: string }
export interface PastPlan { day: number; slots: number; upgrades: readonly Upgrade[] }
export interface PlanInput {
  day: number; slots: number;
  /** The same object for as long as nothing changes but the day, the slots, the past plans and the
   * scans of days gone by: a late one that leaves what runs today as it is keeps the object. */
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
