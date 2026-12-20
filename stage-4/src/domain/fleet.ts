/** The whole state the rules work on, and the few ways in which it changes. */
import { Acceptances } from "./acceptances.ts";
import type { Acceptance } from "./acceptances.ts";
import { Advisories } from "./advisories.ts";
import type { Amendment } from "./advisories.ts";
import { recordOf } from "./answers.ts";
import { Callers } from "./callers.ts";
import { Catalog } from "./catalog.ts";
import { DaySums } from "./day-sums.ts";
import { ExposureBook, fixByDay } from "./exposures.ts";
import { History, Scan } from "./history.ts";
import type { Advisory, Deployment, DeploymentRecord, Exposure, Installed, Plan } from "./model.ts";
import { ALL } from "./moments.ts";
import type { Moment } from "./moments.ts";
import { compareText } from "./order.ts";
import { Past } from "./past.ts";
import type { Openings } from "./past.ts";
import { addSummary, RiskSums } from "./risk-sums.ts";
import type { Summary } from "./risk-sums.ts";
import type { PackageKey } from "../versions/index.ts";

/** How many days before the highest accepted day a scan may be dated. */
export const LATEST_SCAN_DAYS = 14;

export interface NewDeployment {
  readonly deployment_id: string;
  readonly team_id: string;
  readonly criticality: number;
  readonly windows: readonly number[];
}

/** How far back an older service's document lets this one look: see `History`. */
export interface Beginning {
  readonly firstDay: number;
  readonly knownFrom: number;
}

export class Fleet {
  readonly teams: ReadonlySet<string>;
  /** In id order. */
  readonly deployments: ReadonlyMap<string, Deployment>;
  readonly callers = new Callers();
  readonly catalog = new Catalog();
  readonly advisories = new Advisories();
  readonly acceptances = new Acceptances();
  readonly exposures: ExposureBook;
  /** The sums of the open exposures. */
  readonly sums = new RiskSums();
  readonly daySums = new DaySums();
  readonly history: History;
  readonly past: Past;
  /** In the order they were made, which is day order. */
  readonly plans = new Map<number, Plan>();
  /** The highest day accepted so far. */
  day = 0;
  /** How many requests were accepted so far. */
  accepted = 0;
  /**
   * Another object after every change to anything but the day, the plans and the tokens. What
   * was worked out from the rest of the fleet is right for as long as this is the same object.
   */
  state: object = {};
  /** For deployments with late scans, openings on a day that no later scan can change. */
  readonly #settledOpenings = new Map<string, Openings>();

  constructor(
    teams: Iterable<string>,
    deployments: readonly NewDeployment[],
    { firstDay, knownFrom }: Beginning = { firstDay: 0, knownFrom: 0 },
  ) {
    this.teams = new Set(teams);
    this.history = new History(firstDay, knownFrom);
    this.past = new Past(this.history, this.advisories, this.acceptances);
    const inOrder = [...deployments].sort((a, b) => compareText(a.deployment_id, b.deployment_id));
    this.deployments = new Map(
      inOrder.map((one) => {
        const { accepted: scans } = this.history.of(one.deployment_id);
        const nothing = { frozen: [], running: [], packages: new Map(), last_scan_day: null };
        return [one.deployment_id, { ...one, ...nothing, scans }];
      }),
    );
    this.exposures = new ExposureBook([...this.deployments.keys()], {
      came: (exposure) => this.#count(1, exposure),
      went: (exposure) => this.#count(-1, exposure),
    });
  }

  /** Gives the next accepted request its place, and moves on to its day if that is later. */
  accept(day: number): Moment {
    const at = { day, seq: this.accepted };
    this.accepted += 1;
    if (day > this.day) {
      this.daySums.end(this.day, this.sums.rows());
      this.day = day;
      this.history.dayStarts.push(at);
    }
    return at;
  }

  /** Keeps the deployment's record as it is now, for the answer. */
  keepRecord(deployment: Deployment): DeploymentRecord {
    const record = recordOf(deployment);
    this.history.records.push(record);
    return record;
  }

  // ---- advisories ----------------------------------------------------------------------

  publishAdvisory(advisory: Advisory, at: Moment): void {
    this.advisories.publish(advisory, at);
    this.#openWhereItHolds(advisory.advisory_id, at.day, new Map());
  }

  amendAdvisory(advisoryId: string, amendment: Amendment, at: Moment): void {
    this.#revise(advisoryId, at.day, () => this.advisories.amend(advisoryId, amendment, at));
  }

  withdrawAdvisory(advisoryId: string, at: Moment): void {
    this.#revise(advisoryId, at.day, () => this.advisories.withdraw(advisoryId, at));
  }

  /** Flags an advisory. When it was exploited before, the days since then are corrected. */
  flagExploited(advisoryId: string, exploitedDay: number, { day, seq }: Moment): void {
    for (const { from, to } of this.daySums.stretches(exploitedDay, day - 1)) {
      const view = { day: from, cut: ALL };
      const rows = this.past.countFlagged(this.deployments.keys(), advisoryId, view);
      if (rows.length > 0) this.daySums.flagCorrections.push({ seq, from, to, rows });
    }
    this.#revise(advisoryId, day, () => this.advisories.flag(advisoryId, exploitedDay, seq));
  }

  /** Changes an advisory. Exposures that hold before and after go on from the day they opened. */
  #revise(advisoryId: string, day: number, change: () => void): void {
    const openedDays = new Map<string, number>();
    for (const id of this.deployments.keys()) {
      const exposure = this.exposures.find(id, advisoryId);
      if (!exposure) continue;
      openedDays.set(id, exposure.opened_day);
      this.exposures.remove(exposure);
    }
    change();
    this.#openWhereItHolds(advisoryId, day, openedDays);
  }

  #openWhereItHolds(advisoryId: string, day: number, openedDays: ReadonlyMap<string, number>) {
    const { package: key } = this.advisories.get(advisoryId)!;
    for (const { deployment_id, packages } of this.deployments.values()) {
      const version = packages.get(key);
      if (version === undefined || !this.advisories.affecting(key, version).has(advisoryId)) continue;
      const openedDay = openedDays.get(deployment_id) ?? day;
      this.exposures.add(this.#exposure(deployment_id, advisoryId, version, openedDay));
    }
  }

  // ---- deployments ---------------------------------------------------------------------

  setUp(deployment: Deployment, change: Partial<Pick<Deployment, "criticality" | "windows">>, at: Moment) {
    const { deployment_id } = deployment;
    const open = this.exposures.of(deployment_id);
    for (const exposure of open) this.#count(-1, exposure);
    deployment.criticality = change.criticality ?? deployment.criticality;
    deployment.windows = change.windows ?? deployment.windows;
    for (const exposure of open) this.#count(1, exposure);
    const { criticality, windows } = deployment;
    this.history.addSettings({ deployment_id, criticality, windows, day: at.day, seq: at.seq });
  }

  acceptRisk(acceptance: Acceptance): void {
    const { deployment_id, advisory_id } = acceptance;
    const exposure = this.exposures.find(deployment_id, advisory_id)!;
    this.exposures.remove(exposure);
    this.acceptances.add(acceptance);
    const { version, opened_day } = exposure;
    this.exposures.add(this.#exposure(deployment_id, advisory_id, version, opened_day));
  }

  /** Records what a deployment ran from a day on, which can be earlier than today. */
  recordScan(deployment: Deployment, reported: readonly Installed[], at: Moment): void {
    const running = [...reported].sort((a, b) =>
      compareText(a.release.package, b.release.package),
    );
    this.history.lists.push(running);
    const scan = new Scan(deployment.deployment_id, at, this.day, running);
    if (at.day < this.day) this.#scanLate(deployment, scan);
    else this.#scanNow(deployment, scan);
  }

  #scanNow(deployment: Deployment, scan: Scan): void {
    const before = deployment.packages;
    this.history.addScan(scan);
    restoreScan(deployment, scan);
    const after = deployment.packages;
    /** What holds for each package whose version is another one now. */
    const holding = new Map<PackageKey, ReadonlySet<string>>();
    const opening: Exposure[] = [];
    for (const [key, version] of after) {
      const earlier = before.get(key);
      if (version === earlier) continue;
      const ids = this.advisories.affecting(key, version);
      const idsBefore = this.advisories.affecting(key, earlier);
      holding.set(key, ids);
      for (const id of ids) {
        if (idsBefore.has(id)) continue;
        opening.push(this.#exposure(deployment.deployment_id, id, version, scan.day));
      }
    }
    const keptAt = ({ advisory_id, package: key }: Exposure) => {
      const ids = holding.get(key);
      return !ids || ids.has(advisory_id) ? after.get(key) : undefined;
    };
    this.exposures.rescan(deployment, keptAt, opening);
  }

  /** Works out the days from the scan's on again, and corrects their sums by the difference. */
  #scanLate(deployment: Deployment, scan: Scan): void {
    const { deployment_id } = deployment;
    const start = this.#openingsBefore(deployment_id, scan.day);
    const before = this.#daysFrom(deployment_id, scan.day, start);
    this.history.addScan(scan);
    this.daySums.turnOn(scan.day);
    const after = this.#daysFrom(deployment_id, scan.day, start);
    after.summaries.forEach((summary, i) => {
      const change = addSummary(summary, -1, before.summaries[i]!);
      this.daySums.correctDay({ seq: scan.seq, change });
    });

    restoreScan(deployment, this.history.scanOn(deployment_id, this.day, ALL)!);
    const now = { day: this.day, cut: ALL };
    const open = this.past.listed(deployment_id, now, () => true);
    this.exposures.replace(
      deployment_id,
      open.map((one) => this.past.complete(deployment_id, one, now, after.last)),
    );
  }

  /** The summaries of a deployment for the days from one up to yesterday, as known now. */
  #daysFrom(deploymentId: string, from: number, start: Openings | undefined) {
    const summaries: Summary[] = [];
    let last = start;
    for (let day = from; day < this.day; day++) {
      const view = { day, cut: ALL };
      last = this.past.openings(deploymentId, view, last);
      summaries.push(this.past.summary(deploymentId, view, last));
    }
    return { summaries, last };
  }

  /**
   * The openings at the end of the day before. Those of the last day that no scan can change any
   * more are kept, so that the next late scan need not go back through the whole history.
   */
  #openingsBefore(deploymentId: string, day: number): Openings | undefined {
    const settledDay = this.day - LATEST_SCAN_DAYS - 1;
    let settled = this.#settledOpenings.get(deploymentId);
    if (settledDay >= 0) {
      settled = this.past.openings(deploymentId, { day: settledDay, cut: ALL }, settled);
      this.#settledOpenings.set(deploymentId, settled);
    }
    return day === 0 ? undefined : this.past.openings(deploymentId, { day: day - 1, cut: ALL }, settled);
  }

  // ---- exposures -----------------------------------------------------------------------

  /** An exposure as it is today. */
  #exposure(deploymentId: string, advisoryId: string, version: string, openedDay: number): Exposure {
    const { package: key, severity } = this.advisories.get(advisoryId)!;
    return {
      deployment_id: deploymentId,
      advisory_id: advisoryId,
      package: key,
      version,
      opened_day: openedDay,
      fix_by: fixByDay(openedDay, severity),
      accepted_until: this.acceptances.untilOn(deploymentId, advisoryId, this.day),
    };
  }

  #count(sign: 1 | -1, exposure: Exposure): void {
    const { deployment_id, advisory_id, fix_by, accepted_until } = exposure;
    const { severity, exploited_day } = this.advisories.get(advisory_id)!;
    const { criticality } = this.deployments.get(deployment_id)!;
    const isExploited = exploited_day !== null;
    this.sums.count(sign, { fix_by, accepted_until, criticality, severity, isExploited });
  }
}

/** Makes a scan what the deployment runs now, without judging its exposures. */
export function restoreScan(deployment: Deployment, scan: Scan): void {
  deployment.running = scan.running;
  deployment.packages = scan.packages;
  deployment.last_scan_day = scan.day;
}
