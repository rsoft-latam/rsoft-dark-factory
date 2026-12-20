import type { Range } from '../version.ts';

/** What the planner is told. Everything here is as the service knows it on the plan's day. */
export interface PlanRelease { version: string; day: number }
export interface PlanAdvisory {
  advisory_id: string; package: string; ranges: readonly Range[];
  severity: number; likelihood: number; published_day: number; exploited_day: number | null;
}
export interface PlanDeployment {
  deployment_id: string; team_id: string; criticality: number; windows: readonly number[];
  packages: ReadonlyMap<string, string>; last_scan_day: number | null;
}
export interface PlanExposure {
  deployment_id: string; advisory_id: string; package: string; version: string;
  opened_day: number; fix_by: number;
}
export interface Upgrade { deployment_id: string; package: string; version: string }
export interface PastPlan { day: number; slots: number; upgrades: readonly Upgrade[] }
export interface PlanInput {
  day: number; slots: number;
  /** The same object for as long as nothing but the day, the slots and the past plans changes. */
  state: object;
  /** Per package, oldest version first. */
  releases: ReadonlyMap<string, readonly PlanRelease[]>;
  advisories: ReadonlyMap<string, PlanAdvisory>;
  deployments: ReadonlyMap<string, PlanDeployment>;
  /** The open exposures, ordered as in spec §9. */
  exposures: readonly PlanExposure[];
  /** Ascending day. */
  pastPlans: readonly PastPlan[];
}
