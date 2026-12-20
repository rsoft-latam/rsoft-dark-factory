/** The whole state the rules work on, and the few ways in which it changes. */
import { Advisories } from "./advisories.ts";
import { Callers } from "./callers.ts";
import { Catalog } from "./catalog.ts";
import { ExposureBook } from "./exposures.ts";
import type { Advisory, Deployment, Exposure, Plan, Release } from "./model.ts";
import { compareText } from "./order.ts";

export interface NewDeployment {
  readonly deployment_id: string;
  readonly team_id: string;
  readonly criticality: number;
  readonly windows: readonly number[];
}

export class Fleet {
  readonly teams: ReadonlySet<string>;
  /** In id order. */
  readonly deployments: ReadonlyMap<string, Deployment>;
  readonly callers = new Callers();
  readonly catalog = new Catalog();
  readonly advisories = new Advisories();
  readonly exposures = new ExposureBook();
  /** In the order they were made, which is day order. */
  readonly plans = new Map<number, Plan>();
  /** The highest day accepted so far. */
  day = 0;

  constructor(teams: Iterable<string>, deployments: readonly NewDeployment[]) {
    this.teams = new Set(teams);
    const inOrder = [...deployments].sort((a, b) => compareText(a.deployment_id, b.deployment_id));
    this.deployments = new Map(
      inOrder.map((one) => [
        one.deployment_id,
        { ...one, running: [], packages: new Map(), last_scan_day: null },
      ]),
    );
  }

  publishAdvisory(advisory: Advisory): void {
    this.advisories.add(advisory);
    for (const deployment of this.deployments.values()) {
      const version = deployment.packages.get(advisory.package);
      if (version !== undefined) {
        this.exposures.judge(deployment, advisory, version, advisory.published_day);
      }
    }
  }

  /** Records what a deployment runs, and opens and closes its exposures accordingly. */
  recordScan(deployment: Deployment, running: readonly Release[], day: number): void {
    const before = deployment.packages;
    setRunning(deployment, running, day);
    const after = deployment.packages;
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const version = after.get(name);
      if (version === before.get(name)) continue;
      for (const advisory of this.advisories.ofPackage(name)) {
        this.exposures.judge(deployment, advisory, version, day);
      }
    }
  }

  /** Every open exposure, in deployment order and then advisory order. */
  openExposures(): Exposure[] {
    return [...this.deployments.keys()].flatMap((id) => this.exposures.of(id));
  }
}

/** Sets what a deployment runs, without judging its exposures. */
export function setRunning(deployment: Deployment, running: readonly Release[], day: number | null) {
  deployment.running = [...running].sort((a, b) => compareText(a.package, b.package));
  deployment.packages = new Map(deployment.running.map((one) => [one.package, one.version]));
  deployment.last_scan_day = day;
}
