/**
 * What every deployment has run and how it was set up, by moment. Nothing is taken away from it:
 * a late scan goes to its place among the others, marked with when it was accepted.
 */
import type { PackageKey } from "../versions/index.ts";
import type { DeploymentRecord, Installed } from "./model.ts";
import { ALL, insertMoment, lastPlace } from "./moments.ts";
import type { Moment } from "./moments.ts";
import { compareText, lowerBound } from "./order.ts";

/** A scan: what ran from its day on. */
export class Scan implements Moment {
  readonly deployment_id: string;
  readonly day: number;
  readonly seq: number;
  /** The highest accepted day when it was accepted. */
  readonly received: number;
  /** In package order. */
  readonly running: readonly Installed[];
  #packages: ReadonlyMap<PackageKey, string> | null = null;

  constructor(
    deploymentId: string,
    { day, seq }: Moment,
    received: number,
    running: readonly Installed[],
  ) {
    this.deployment_id = deploymentId;
    this.day = day;
    this.seq = seq;
    this.received = received;
    this.running = running;
  }

  /** Released versions by package, in package order. */
  get packages(): ReadonlyMap<PackageKey, string> {
    this.#packages ??= packagesOf(this.running);
    return this.#packages;
  }

  /** The released version of a package. `hint` is where it stands in another scan. */
  versionOf(key: PackageKey, hint: number): string | undefined {
    const there = this.running[hint];
    if (there?.release.package === key) return there.release.version;
    const place = lowerBound(this.running, key, (one, wanted) =>
      compareText(one.release.package, wanted),
    );
    const found = this.running[place]?.release;
    return found?.package === key ? found.version : undefined;
  }
}

/** How a deployment is set up from a moment on. */
export interface Settings extends Moment {
  readonly deployment_id: string;
  readonly criticality: number;
  readonly windows: readonly number[];
}

export interface Timeline {
  readonly scans: Scan[];
  /** The same scans in the order they were accepted. */
  readonly accepted: Scan[];
  readonly settings: Settings[];
}

export class History {
  /** The first day that can be read: later than 0 after taking over an older service's state. */
  readonly firstDay: number;
  /**
   * What was known can be read from this day on, and no scan may be dated before it: the highest
   * day of the document of an older service, or 0.
   */
  readonly knownFrom: number;
  /** Everything below only grows, in the order it was accepted. */
  readonly lists: (readonly Installed[])[] = [];
  readonly records: DeploymentRecord[] = [];
  readonly scans: Scan[] = [];
  readonly settings: Settings[] = [];
  /** The first request of each day that was the highest one. */
  readonly dayStarts: Moment[] = [];
  readonly #timelines = new Map<string, Timeline>();

  constructor(firstDay: number, knownFrom: number) {
    this.firstDay = firstDay;
    this.knownFrom = knownFrom;
  }

  addScan(scan: Scan): void {
    this.scans.push(scan);
    const { scans, accepted } = this.of(scan.deployment_id);
    insertMoment(scans, scan);
    accepted.push(scan);
  }

  addSettings(settings: Settings): void {
    this.settings.push(settings);
    this.of(settings.deployment_id).settings.push(settings);
  }

  of(deploymentId: string): Timeline {
    let timeline = this.#timelines.get(deploymentId);
    if (!timeline) this.#timelines.set(deploymentId, (timeline = { scans: [], accepted: [], settings: [] }));
    return timeline;
  }

  /** The place of the first request that was not yet accepted at the end of day `known`. */
  cutAfter(known: number): number {
    const place = lowerBound(this.dayStarts, known + 1, (one, wanted) => one.day - wanted);
    return this.dayStarts[place]?.seq ?? ALL;
  }

  scanOn(deploymentId: string, day: number, cut: number): Scan | undefined {
    const { scans } = this.of(deploymentId);
    return scans[lastPlace(scans, day, cut)];
  }

  settingsOn(deploymentId: string, day: number): Settings {
    const { settings } = this.of(deploymentId);
    return settings[lastPlace(settings, day, ALL)]!;
  }
}

export function packagesOf(running: readonly Installed[]): Map<PackageKey, string> {
  return new Map(running.map(({ release }) => [release.package, release.version]));
}
