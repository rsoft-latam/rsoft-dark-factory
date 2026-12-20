/** The whole state the rules work on, and the few ways in which it changes. */
import { Advisories } from "./advisories.ts";
import { Callers } from "./callers.ts";
import { Catalog } from "./catalog.ts";
import { recordOf } from "./answers.ts";
import { ExposureBook } from "./exposures.ts";
import { History } from "./history.ts";
import type { Advisory, Deployment, DeploymentRecord, Exposure, Installed, Plan } from "./model.ts";
import { compareText } from "./order.ts";
import { RiskSums } from "./risk-sums.ts";
import type { PackageKey } from "../versions/index.ts";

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
  readonly sums = new RiskSums();
  readonly history: History;
  /** In the order they were made, which is day order. */
  readonly plans = new Map<number, Plan>();
  /** The highest day accepted so far. */
  day = 0;
  /**
   * Another object after every change to anything but the day, the plans and the tokens. What
   * was worked out from the rest of the fleet is right for as long as this is the same object.
   */
  state: object = {};

  /** Earlier days than `firstDay` cannot be read. */
  constructor(teams: Iterable<string>, deployments: readonly NewDeployment[], firstDay = 0) {
    this.teams = new Set(teams);
    const inOrder = [...deployments].sort((a, b) => compareText(a.deployment_id, b.deployment_id));
    this.deployments = new Map(
      inOrder.map((one) => [
        one.deployment_id,
        { ...one, frozen: [], running: [], packages: new Map(), last_scan_day: null },
      ]),
    );
    this.exposures = new ExposureBook([...this.deployments.keys()], {
      opened: (exposure) => this.#count(1, exposure),
      closed: (exposure) => this.#count(-1, exposure),
    });
    this.history = new History(firstDay, this.advisories);
  }

  /** Moves on to a later day. The one that ends here can be read from now on. */
  beginDay(day: number): void {
    this.history.noteSums(this.day, this.sums.rows());
    this.day = day;
  }

  /** Notes the deployment as it is now, and returns the record. */
  noteRecord(deployment: Deployment, day: number): DeploymentRecord {
    const record = recordOf(deployment);
    this.history.records.push(record);
    this.history.noteDeployment(record, day);
    return record;
  }

  flagExploited(advisory: Advisory, day: number): Advisory {
    const flagged = { ...advisory, exploited_day: day };
    const open = [...this.deployments.values()].flatMap(
      (deployment) => this.exposures.find(deployment, advisory) ?? [],
    );
    for (const exposure of open) this.#count(-1, exposure);
    this.advisories.replace(flagged);
    for (const exposure of open) this.#count(1, exposure);
    return flagged;
  }

  setCriticality(deployment: Deployment, criticality: number): void {
    const open = this.exposures.of(deployment.deployment_id);
    for (const exposure of open) this.#count(-1, exposure);
    deployment.criticality = criticality;
    for (const exposure of open) this.#count(1, exposure);
  }

  #count(sign: 1 | -1, exposure: Exposure): void {
    const { criticality } = this.deployments.get(exposure.deployment_id)!;
    this.sums.count(sign, exposure, this.advisories.get(exposure.advisory_id)!, criticality);
  }

  publishAdvisory(advisory: Advisory): void {
    this.advisories.add(advisory);
    for (const deployment of this.deployments.values()) {
      const version = deployment.packages.get(advisory.package);
      if (version !== undefined && this.advisories.covers(advisory, version)) {
        this.exposures.open(deployment, advisory, version, advisory.published_day);
      }
    }
  }

  /** Records what a deployment runs, and opens and closes its exposures accordingly. */
  recordScan(deployment: Deployment, running: readonly Installed[], day: number): void {
    const before = deployment.packages;
    setRunning(deployment, running, day);
    const after = deployment.packages;
    /** What holds for each package whose version is another one now. */
    const holding = new Map<PackageKey, ReadonlySet<string>>();
    const opening: { advisory: Advisory; version: string }[] = [];
    for (const [key, version] of after) {
      const earlier = before.get(key);
      if (version === earlier) continue;
      const ids = this.advisories.affecting(key, version);
      const idsBefore = this.advisories.affecting(key, earlier);
      holding.set(key, ids);
      for (const id of ids) {
        if (!idsBefore.has(id)) opening.push({ advisory: this.advisories.get(id)!, version });
      }
    }
    const keptAt = ({ advisory_id, package: key }: Exposure) => {
      const ids = holding.get(key);
      return !ids || ids.has(advisory_id) ? after.get(key) : undefined;
    };
    this.exposures.rescan(deployment, keptAt, opening, day);
  }
}

function setRunning(deployment: Deployment, running: readonly Installed[], day: number) {
  deployment.running = [...running].sort((a, b) =>
    compareText(a.release.package, b.release.package),
  );
  deployment.packages = packagesOf(running);
  deployment.last_scan_day = day;
}

/** Released versions by package. */
function packagesOf(running: readonly Installed[]): Map<PackageKey, string> {
  return new Map(running.map(({ release }) => [release.package, release.version]));
}

/** Puts a deployment back as a record shows it, without judging its exposures. */
export function restoreRecord(deployment: Deployment, record: DeploymentRecord): void {
  deployment.criticality = record.criticality;
  deployment.windows = record.windows;
  deployment.running = record.running;
  deployment.packages = packagesOf(record.running);
  deployment.last_scan_day = record.last_scan_day;
}
