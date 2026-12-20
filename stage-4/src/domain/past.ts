/**
 * Exposures at the end of any day, as known at any time since. They are worked out from the
 * scans and the advisories when somebody asks. Nothing about them is stored.
 */
import type { PackageKey } from "../versions/index.ts";
import type { Acceptances } from "./acceptances.ts";
import type { Advisories } from "./advisories.ts";
import { fixByDay } from "./exposures.ts";
import type { History, Scan } from "./history.ts";
import type { Exposure, Installed } from "./model.ts";
import { ALL, earlierPlace, isLater, lastPlace } from "./moments.ts";
import type { Moment } from "./moments.ts";
import { compareText } from "./order.ts";
import { noSummary, weightIn } from "./risk-sums.ts";
import type { Counted, Summary } from "./risk-sums.ts";

/** The day to show, at its end, and the first request that is not known yet. */
export interface View {
  readonly day: number;
  readonly cut: number;
}

/** An exposure that is open in a view, before the day it opened on is worked out. */
export interface PastExposure {
  readonly advisory_id: string;
  readonly installed: Installed;
}

/** The opening days of a deployment's exposures at the end of a day. */
export interface Openings {
  readonly day: number;
  readonly opened: ReadonlyMap<string, number>;
}

/** Days on which one exposure counts the same. */
export interface CountedDays {
  readonly from: number;
  readonly to: number;
  readonly counted: Counted;
}

export class Past {
  readonly history: History;
  readonly advisories: Advisories;
  readonly acceptances: Acceptances;
  /** The opening day of exposures that were open already when the history begins. */
  readonly #openedBefore = new Map<string, Map<string, number>>();

  constructor(history: History, advisories: Advisories, acceptances: Acceptances) {
    this.history = history;
    this.advisories = advisories;
    this.acceptances = acceptances;
  }

  noteOpenedBefore(deploymentId: string, advisoryId: string, openedDay: number): void {
    let opened = this.#openedBefore.get(deploymentId);
    if (!opened) this.#openedBefore.set(deploymentId, (opened = new Map()));
    opened.set(advisoryId, openedDay);
  }

  openedBefore(deploymentId: string, advisoryId: string): number | undefined {
    return this.#openedBefore.get(deploymentId)?.get(advisoryId);
  }

  /** Everything told to `noteOpenedBefore`, for the snapshot. */
  *allOpenedBefore(): Generator<[deploymentId: string, advisoryId: string, openedDay: number]> {
    for (const [id, opened] of this.#openedBefore) {
      for (const [advisoryId, day] of opened) yield [id, advisoryId, day];
    }
  }

  /**
   * A deployment in a view. `earlier` are its openings at the end of an earlier day, with the same
   * knowledge: they save going back further than that day.
   */
  at(deploymentId: string, view: View, earlier?: Openings): DeploymentPast {
    return new DeploymentPast(this, deploymentId, view, earlier);
  }

  /**
   * How a deployment's exposure to one advisory counts between two days, as known now. The days
   * without it are left out, and so is whether it was exploited. `openSince` is the day on which
   * the exposure opened that is there today, if there is one.
   */
  countedDays(
    deploymentId: string, advisoryId: string, from: number, to: number, openSince: number | undefined,
  ): CountedDays[] {
    const { scans, settings } = this.history.of(deploymentId);
    const { package: key } = this.advisories.get(advisoryId)!;
    const isUniform = this.#countsTheSame(deploymentId, advisoryId, from, to);
    const allDays = (openedDay: (there: DeploymentPast) => number): CountedDays[] => {
      const there = this.at(deploymentId, { day: from, cut: ALL });
      const counted = there.counted(advisoryId, openedDay(there));
      return [{ from, to, counted: { ...counted, isExploited: false } }];
    };
    if (isUniform && openSince !== undefined && openSince <= from) return allDays(() => openSince);
    const held = this.#heldThroughout(deploymentId, advisoryId, from, to);
    if (held === "never") return [];
    if (isUniform && held === "always") {
      return allDays((there) => there.openedDay(there.exposureTo(advisoryId, key)!));
    }
    const starts = new Set([from]);
    for (const list of [scans, settings, this.advisories.past(advisoryId).terms]) {
      for (let i = lastPlace(list, to, ALL); i >= 0 && list[i]!.day > from; i--) starts.add(list[i]!.day);
    }
    for (const accepted of this.acceptances.of(deploymentId, advisoryId)) {
      if (from < accepted.from && accepted.from <= to) starts.add(accepted.from);
    }
    const found: CountedDays[] = [];
    let earlier: Openings | undefined;
    for (const start of [...starts].sort((a, b) => a - b)) {
      const there = this.at(deploymentId, { day: start, cut: ALL }, earlier);
      const exposure = there.exposureTo(advisoryId, key);
      const last = found.at(-1);
      const before = last && last.to === to ? last : undefined;
      if (!exposure) {
        if (before) found[found.length - 1] = { ...before, to: start - 1 };
        earlier = { day: start, opened: new Map() };
        continue;
      }
      const opened = there.openedDay(exposure);
      earlier = { day: start, opened: new Map([[advisoryId, opened]]) };
      const counted = { ...there.counted(advisoryId, opened), isExploited: false };
      if (before && isSameCount(before.counted, counted)) continue;
      if (before) found[found.length - 1] = { ...before, to: start - 1 };
      found.push({ from: start, to, counted });
    }
    return found.filter((one) => one.from <= one.to);
  }

  /** Whether nothing changes between two days in how an exposure counts while it is open. */
  #countsTheSame(deploymentId: string, advisoryId: string, from: number, to: number): boolean {
    const { settings } = this.history.of(deploymentId);
    const { terms } = this.advisories.past(advisoryId);
    const isSame = (list: readonly Moment[]) => lastPlace(list, from, ALL) === lastPlace(list, to, ALL);
    const isAccepted = this.acceptances.of(deploymentId, advisoryId).length > 0;
    return lastPlace(terms, from, ALL) >= 0 && isSame(terms) && isSame(settings) && !isAccepted;
  }

  /** Whether an exposure held at the end of all days between two, or of none of them. */
  #heldThroughout(deploymentId: string, advisoryId: string, from: number, to: number) {
    const { scans } = this.history.of(deploymentId);
    const { package: key } = this.advisories.get(advisoryId)!;
    const { terms } = this.advisories.past(advisoryId);
    const place = lastPlace(terms, from, ALL);
    if (place < 0 || lastPlace(terms, to, ALL) !== place) return "sometimes";
    let hint = 0;
    let [holding, others] = [0, 0];
    for (let i = lastPlace(scans, to, ALL); i >= 0; i--) {
      const scan = scans[i]!;
      hint = Math.max(scan.placeOf(key, hint), 0);
      const { release } = scan.running[hint] ?? {};
      if (release?.package === key && terms[place]!.coverage.has(release.version)) holding += 1;
      else others += 1;
      if (scan.day <= from) break;
    }
    if (holding === 0) return "never";
    const startsLater = lastPlace(scans, from, ALL) < 0;
    return others > 0 || startsLater ? "sometimes" : "always";
  }
}

/** One deployment in one view. */
export class DeploymentPast {
  readonly #past: Past;
  readonly #deploymentId: string;
  readonly #view: View;
  readonly #earlier: Openings | undefined;
  readonly #scans: readonly Scan[];
  readonly #place: number;
  readonly #tracks = new Map<PackageKey, PackageTrack>();

  constructor(past: Past, deploymentId: string, view: View, earlier: Openings | undefined) {
    this.#past = past;
    this.#deploymentId = deploymentId;
    this.#view = view;
    this.#earlier = earlier;
    this.#scans = past.history.of(deploymentId).scans;
    this.#place = lastPlace(this.#scans, view.day, view.cut);
  }

  /** The scan that says what runs. */
  get scan(): Scan | undefined {
    return this.#scans[this.#place];
  }

  /** What the deployment is exposed to, by package. */
  open(isWanted: (key: PackageKey) => boolean = () => true): PastExposure[] {
    const found: PastExposure[] = [];
    for (const installed of this.scan?.running ?? []) {
      const { package: key, version } = installed.release;
      if (!isWanted(key)) continue;
      for (const advisory_id of this.#past.advisories.affectingOn(key, version, this.#view.day)) {
        found.push({ advisory_id, installed });
      }
    }
    return found;
  }

  /** The same in advisory order. */
  listed(isWanted: (key: PackageKey) => boolean = () => true): PastExposure[] {
    return this.open(isWanted).sort((a, b) => compareText(a.advisory_id, b.advisory_id));
  }

  exposureTo(advisoryId: string, key: PackageKey): PastExposure | undefined {
    const installed = this.scan?.find(key);
    if (!installed) return undefined;
    const ids = this.#past.advisories.affectingOn(key, installed.release.version, this.#view.day);
    return ids.has(advisoryId) ? { advisory_id: advisoryId, installed } : undefined;
  }

  /** The whole exposure, with the fix-by day and the acceptance of the day shown. */
  complete(one: PastExposure): Exposure {
    const { package: key, version } = one.installed.release;
    const { advisory_id } = one;
    const opened_day = this.openedDay(one);
    const { fix_by, accepted_until } = this.counted(advisory_id, opened_day);
    const deployment_id = this.#deploymentId;
    return { deployment_id, advisory_id, package: key, version, opened_day, fix_by, accepted_until };
  }

  /**
   * The opening days of everything open in the view. `today` are those of the exposures that are
   * open now: one that opened by the day shown has been open since, so it opened on the same day.
   */
  openings(today: ReadonlyMap<string, number> = new Map()): Openings {
    const { day } = this.#view;
    const opened = this.open().map((one) => {
      const since = today.get(one.advisory_id);
      return [one.advisory_id, since !== undefined && since <= day ? since : this.openedDay(one)] as const;
    });
    return { day, opened: new Map(opened) };
  }

  /** What the deployment adds to the summary of the view. */
  summary({ opened }: Openings): Summary {
    const { day } = this.#view;
    const summary = noSummary(day);
    for (const [advisoryId, openedDay] of opened) {
      const counted = this.counted(advisoryId, openedDay);
      const isOverdue = day > counted.fix_by && counted.accepted_until === null;
      summary.open_exposures += 1;
      if (counted.isExploited) summary.exploited_open += 1;
      if (isOverdue) summary.overdue += 1;
      if (counted.accepted_until === null) summary.risk += weightIn(counted, isOverdue);
    }
    return summary;
  }

  counted(advisoryId: string, openedDay: number): Counted {
    const { day, cut } = this.#view;
    const { severity } = this.#past.advisories.termsOn(advisoryId, day)!;
    const exploitedDay = this.#past.advisories.exploitedDay(advisoryId, cut);
    return {
      fix_by: fixByDay(openedDay, severity),
      accepted_until: this.#past.acceptances.untilOn(this.#deploymentId, advisoryId, day),
      criticality: this.#criticality,
      severity,
      isExploited: exploitedDay !== null && exploitedDay <= day,
    };
  }

  /**
   * The day of the first moment from which rule 2 has held without a break. This goes back through
   * the scans and the advisory's terms, whichever of the two changed last.
   */
  openedDay({ advisory_id, installed }: PastExposure): number {
    const { terms } = this.#past.advisories.past(advisory_id);
    const track = this.#trackOf(installed);
    let step = 0;
    let here = track.at(step)!;
    let termsPlace = lastPlace(terms, this.#view.day, ALL);
    let saying = terms[termsPlace]!;
    for (;;) {
      const isScanLater = isLater(here.scan, saying);
      const since = isScanLater ? here.scan.day : saying.day;
      if (this.#earlier && since <= this.#earlier.day) return this.#earlier.opened.get(advisory_id)!;
      if (isScanLater) {
        const before = track.at((step += 1));
        if (!before) return this.#past.openedBefore(this.#deploymentId, advisory_id) ?? since;
        if (before.version === undefined || !saying.coverage.has(before.version)) return since;
        here = before;
      } else {
        const before = terms[(termsPlace -= 1)];
        if (!before?.coverage.has(here.version!)) return since;
        saying = before;
      }
    }
  }

  #criticalityThen: number | null = null;

  get #criticality(): number {
    this.#criticalityThen ??= this.#past.history.settingsOn(
      this.#deploymentId, this.#view.day,
    ).criticality;
    return this.#criticalityThen;
  }

  #trackOf({ release }: Installed): PackageTrack {
    let track = this.#tracks.get(release.package);
    if (!track) {
      track = new PackageTrack(this.#scans, this.#place, this.#view.cut, release.package);
      this.#tracks.set(release.package, track);
    }
    return track;
  }
}

/** A scan, with the version of one package in it. */
interface Step {
  readonly scan: Scan;
  readonly version: string | undefined;
}

/** The versions of one package in the scans before a place, latest first, read when needed. */
class PackageTrack {
  readonly #scans: readonly Scan[];
  readonly #cut: number;
  readonly #package: PackageKey;
  readonly #steps: Step[] = [];
  #next: number;
  /** Where the package stood in the last scan: mostly it stands there in the one before too. */
  #hint = 0;

  constructor(scans: readonly Scan[], place: number, cut: number, name: PackageKey) {
    this.#scans = scans;
    this.#cut = cut;
    this.#package = name;
    this.#next = place;
  }

  at(step: number): Step | undefined {
    while (this.#steps.length <= step && this.#next >= 0) {
      const scan = this.#scans[this.#next]!;
      const place = scan.placeOf(this.#package, this.#hint);
      if (place >= 0) this.#hint = place;
      this.#steps.push({ scan, version: scan.running[place]?.release.version });
      this.#next = earlierPlace(this.#scans, this.#next, this.#cut);
    }
    return this.#steps[step];
  }
}

function isSameCount(a: Counted, b: Counted): boolean {
  return a.fix_by === b.fix_by && a.accepted_until === b.accepted_until &&
    a.criticality === b.criticality && a.severity === b.severity;
}
