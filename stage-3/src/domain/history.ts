/**
 * The fleet at the end of earlier days. What a deployment ran and how it was set up is kept for
 * every scan and change. Which exposures were open then, and since when, follows from that and
 * from the advisories, so closed exposures are not kept.
 */
import type { PackageKey } from "../versions/index.ts";
import type { Advisories } from "./advisories.ts";
import type { Deployment, DeploymentRecord, Exposure, Installed } from "./model.ts";
import { compareText, lowerBound } from "./order.ts";
import { fixByDay } from "./exposures.ts";
import type { DueSum } from "./risk-sums.ts";

/** Something that has been so from a day on. */
interface Since<Value> {
  readonly day: number;
  readonly value: Value;
}

/** An exposure that was open on a past day, before the day it opened on is worked out. */
export interface PastExposure {
  readonly deployment_id: string;
  readonly advisory_id: string;
  readonly installed: Installed;
}

/** What one deployment has run and how it was set up, oldest first. */
interface Timeline {
  readonly records: Since<DeploymentRecord>[];
  /** The released version of each package; null from the day it stopped running. */
  readonly versions: Map<PackageKey, Since<string | null>[]>;
}

export class History {
  /** The first day that can be read: later than 0 after taking over an older service's state. */
  readonly firstDay: number;
  readonly #advisories: Advisories;
  readonly #timelines = new Map<string, Timeline>();
  /** The opening day of exposures that were open already when the history begins. */
  readonly #openedBefore = new Map<string, Map<string, number>>();
  readonly #sums: Since<readonly DueSum[]>[] = [];

  constructor(firstDay: number, advisories: Advisories) {
    this.firstDay = firstDay;
    this.#advisories = advisories;
  }

  /** Notes how a deployment is from this day on. Its record must not change afterwards. */
  noteDeployment(record: DeploymentRecord, packages: Deployment["packages"], day: number): void {
    let timeline = this.#timelines.get(record.deployment_id);
    if (!timeline) {
      timeline = { records: [], versions: new Map() };
      this.#timelines.set(record.deployment_id, timeline);
    }
    const { records, versions } = timeline;
    const isSameScan = records.at(-1)?.value.running === record.running;
    records.push({ day, value: record });
    if (isSameScan) return;
    for (const [key, version] of packages) {
      const known = versions.get(key);
      if (!known) versions.set(key, [{ day, value: version }]);
      else if (known.at(-1)!.value !== version) known.push({ day, value: version });
    }
    for (const [key, known] of versions) {
      if (!packages.has(key) && known.at(-1)!.value !== null) known.push({ day, value: null });
    }
  }

  noteOpenedBefore(deploymentId: string, advisoryId: string, openedDay: number): void {
    let opened = this.#openedBefore.get(deploymentId);
    if (!opened) this.#openedBefore.set(deploymentId, (opened = new Map()));
    opened.set(advisoryId, openedDay);
  }

  /** Notes the sums at the end of a day. They hold until the next day that is noted. */
  noteSums(day: number, rows: readonly DueSum[]): void {
    this.#sums.push({ day, value: rows });
  }

  /** The sums at the end of a day before the present one. */
  sumsOn(day: number): readonly DueSum[] {
    return at(this.#sums, day) ?? [];
  }

  /** The deployment's record at the end of the day. */
  recordOn(deploymentId: string, day: number): DeploymentRecord {
    return at(this.#timelines.get(deploymentId)!.records, day)!;
  }

  /** The deployment's exposures at the end of the day, in advisory order. */
  exposuresOn(
    deploymentId: string,
    day: number,
    isWanted: (key: PackageKey) => boolean,
  ): PastExposure[] {
    const found: PastExposure[] = [];
    for (const installed of this.recordOn(deploymentId, day).running) {
      const { package: key, version } = installed.release;
      if (!isWanted(key)) continue;
      for (const advisory of this.#advisories.ofPackage(key)) {
        if (advisory.published_day > day || !this.#advisories.covers(advisory, version)) continue;
        found.push({ deployment_id: deploymentId, advisory_id: advisory.advisory_id, installed });
      }
    }
    return found.sort((a, b) => compareText(a.advisory_id, b.advisory_id));
  }

  /** The whole exposure: it opened when the advisory came, or with the first scan that fits. */
  complete({ deployment_id, advisory_id, installed }: PastExposure, day: number): Exposure {
    const advisory = this.#advisories.get(advisory_id)!;
    const { package: key, version } = installed.release;
    const versions = this.#timelines.get(deployment_id)!.versions.get(key)!;
    let first = lowerBound(versions, day + 1, (one, wanted) => one.day - wanted) - 1;
    while (first > 0 && versions[first]!.day > advisory.published_day) {
      const earlier = versions[first - 1]!.value;
      if (earlier === null || !this.#advisories.covers(advisory, earlier)) break;
      first -= 1;
    }
    const before = first === 0 ? this.#openedBefore.get(deployment_id)?.get(advisory_id) : undefined;
    const opened_day = before ?? Math.max(versions[first]!.day, advisory.published_day);
    const fix_by = fixByDay(opened_day, advisory.severity);
    return { deployment_id, advisory_id, package: key, version, opened_day, fix_by };
  }

  /** Everything noted, for the snapshot. */
  *notedDeployments(): Generator<Since<DeploymentRecord>> {
    for (const { records } of this.#timelines.values()) yield* records;
  }

  *notedOpenings(): Generator<[deploymentId: string, advisoryId: string, openedDay: number]> {
    for (const [id, opened] of this.#openedBefore) {
      for (const [advisoryId, day] of opened) yield [id, advisoryId, day];
    }
  }

  notedSums(): readonly Since<readonly DueSum[]>[] {
    return this.#sums;
  }
}

/** The value at the end of the day, in a list that is in day order. */
function at<Value>(list: readonly Since<Value>[], day: number): Value | undefined {
  return list[lowerBound(list, day + 1, (one, wanted) => one.day - wanted) - 1]?.value;
}
