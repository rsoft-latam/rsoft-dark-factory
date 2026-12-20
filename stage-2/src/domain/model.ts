/** What the service knows about: the things of the specification, without behaviour. */
import type { Range } from "../version.ts";

export interface Release {
  readonly package: string;
  readonly version: string;
  readonly day: number;
}

export interface Advisory {
  readonly advisory_id: string;
  readonly package: string;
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
  /** What the latest scan reported, in package order. */
  running: readonly Release[];
  /** The same as `running`: version by package name. */
  packages: ReadonlyMap<string, string>;
  last_scan_day: number | null;
}

/** A deployment's record as it was at one moment. */
export type DeploymentRecord = Readonly<Omit<Deployment, "packages">>;

/** One deployment exposed to one advisory, from the day it opened. */
export interface Exposure {
  readonly deployment_id: string;
  readonly advisory_id: string;
  readonly package: string;
  readonly version: string;
  readonly opened_day: number;
  readonly fix_by: number;
}

export interface Upgrade {
  readonly deployment_id: string;
  readonly package: string;
  readonly version: string;
}

export interface Plan {
  readonly day: number;
  readonly slots: number;
  readonly upgrades: readonly Upgrade[];
}
