/** The whole state the rules work on, and the few ways in which it changes. */
import { Advisories } from "./advisories.ts";
import { Callers } from "./callers.ts";
import { Catalog } from "./catalog.ts";
import { ExposureBook } from "./exposures.ts";
import type { Advisory, Deployment, Installed, Plan } from "./model.ts";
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
  readonly exposures: ExposureBook;
  /** In the order they were made, which is day order. */
  readonly plans = new Map<number, Plan>();
  /** The highest day accepted so far. */
  day = 0;
  /**
   * Another object after every change to anything but the day, the plans and the tokens. What
   * was worked out from the rest of the fleet is right for as long as this is the same object.
   */
  state: object = {};

  constructor(teams: Iterable<string>, deployments: readonly NewDeployment[]) {
    this.teams = new Set(teams);
    const inOrder = [...deployments].sort((a, b) => compareText(a.deployment_id, b.deployment_id));
    this.deployments = new Map(
      inOrder.map((one) => [
        one.deployment_id,
        { ...one, frozen: [], running: [], packages: new Map(), last_scan_day: null },
      ]),
    );
    this.exposures = new ExposureBook([...this.deployments.keys()]);
  }

  publishAdvisory(advisory: Advisory): void {
    this.advisories.add(advisory);
    for (const deployment of this.deployments.values()) {
      const version = deployment.packages.get(advisory.package);
      if (version !== undefined) {
        this.#judge(deployment, advisory, version, advisory.published_day);
      }
    }
  }

  /** Records what a deployment runs, and opens and closes its exposures accordingly. */
  recordScan(deployment: Deployment, running: readonly Installed[], day: number): void {
    const before = deployment.packages;
    setRunning(deployment, running, day);
    const after = deployment.packages;
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const version = after.get(name);
      if (version === before.get(name)) continue;
      for (const advisory of this.advisories.ofPackage(name)) {
        this.#judge(deployment, advisory, version, day);
      }
    }
  }

  /** Opens, keeps or closes an exposure now that the deployment runs this version, or none. */
  #judge(deployment: Deployment, advisory: Advisory, version: string | undefined, day: number) {
    if (version !== undefined && this.advisories.covers(advisory, version)) {
      this.exposures.hold(deployment, advisory, version, day);
    } else {
      this.exposures.close(deployment, advisory);
    }
  }
}

/** Sets what a deployment runs, without judging its exposures. */
export function setRunning(deployment: Deployment, running: readonly Installed[], day: number | null) {
  deployment.running = [...running].sort((a, b) =>
    compareText(a.release.package, b.release.package),
  );
  deployment.packages = new Map(
    deployment.running.map(({ release }) => [release.package, release.version]),
  );
  deployment.last_scan_day = day;
}
