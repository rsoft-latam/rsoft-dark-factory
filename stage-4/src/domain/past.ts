/**
 * Exposures at the end of any day, as known at any time since. They are worked out from the
 * scans and the advisories when somebody asks. Nothing about them is stored.
 */
import type { PackageKey } from "../versions/index.ts";
import type { Acceptances } from "./acceptances.ts";
import type { Advisories, Terms } from "./advisories.ts";
import { fixByDay } from "./exposures.ts";
import type { History } from "./history.ts";
import type { Exposure, Installed } from "./model.ts";
import { earlierPlace, isLater, lastPlace } from "./moments.ts";
import { compareText } from "./order.ts";
import { RiskSums, summaryOn } from "./risk-sums.ts";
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
  /** The place of `installed` in its scan. */
  readonly place: number;
}

/** The opening days of a deployment's exposures at the end of an earlier day. */
export interface Openings {
  readonly day: number;
  readonly opened: ReadonlyMap<string, number>;
}

export class Past {
  readonly #history: History;
  readonly #advisories: Advisories;
  readonly #acceptances: Acceptances;
  /** The opening day of exposures that were open already when the history begins. */
  readonly #openedBefore = new Map<string, Map<string, number>>();

  constructor(history: History, advisories: Advisories, acceptances: Acceptances) {
    this.#history = history;
    this.#advisories = advisories;
    this.#acceptances = acceptances;
  }

  noteOpenedBefore(deploymentId: string, advisoryId: string, openedDay: number): void {
    let opened = this.#openedBefore.get(deploymentId);
    if (!opened) this.#openedBefore.set(deploymentId, (opened = new Map()));
    opened.set(advisoryId, openedDay);
  }

  /** The exposures of `noteOpenedBefore`, for the snapshot. */
  *openedBefore(): Generator<[deploymentId: string, advisoryId: string, openedDay: number]> {
    for (const [id, opened] of this.#openedBefore) {
      for (const [advisoryId, day] of opened) yield [id, advisoryId, day];
    }
  }

  /** What a deployment is exposed to in a view, by package. */
  open(
    deploymentId: string,
    { day, cut }: View,
    isWanted: (key: PackageKey) => boolean = () => true,
  ): PastExposure[] {
    const found: PastExposure[] = [];
    const running = this.#history.scanOn(deploymentId, day, cut)?.running ?? [];
    running.forEach((installed, place) => {
      const { package: key, version } = installed.release;
      if (!isWanted(key)) return;
      for (const advisory_id of this.#advisories.affectingOn(key, version, day)) {
        found.push({ advisory_id, installed, place });
      }
    });
    return found;
  }

  /** The same in advisory order. */
  listed(deploymentId: string, view: View, isWanted: (key: PackageKey) => boolean): PastExposure[] {
    const open = this.open(deploymentId, view, isWanted);
    return open.sort((a, b) => compareText(a.advisory_id, b.advisory_id));
  }

  /** The whole exposure, with the fix-by day and the acceptance of the day shown. */
  complete(deploymentId: string, one: PastExposure, view: View, earlier?: Openings): Exposure {
    const { advisory_id, installed } = one;
    const { package: key, version } = installed.release;
    const opened_day = this.#openedDay(deploymentId, one, view, earlier);
    const { severity } = this.#advisories.termsOn(advisory_id, view.day)!;
    const accepted_until = this.#acceptances.untilOn(deploymentId, advisory_id, view.day);
    const fix_by = fixByDay(opened_day, severity);
    return { deployment_id: deploymentId, advisory_id, package: key, version, opened_day, fix_by, accepted_until };
  }

  /** The opening days of everything a deployment is exposed to in a view. */
  openings(deploymentId: string, view: View, earlier?: Openings): Openings {
    const opened = new Map<string, number>();
    for (const one of this.open(deploymentId, view)) {
      opened.set(one.advisory_id, this.#openedDay(deploymentId, one, view, earlier));
    }
    return { day: view.day, opened };
  }

  /** What one deployment adds to the summary of a view. */
  summary(deploymentId: string, view: View, { opened }: Openings): Summary {
    const sums = new RiskSums();
    for (const one of this.open(deploymentId, view)) {
      sums.count(1, this.#counted(deploymentId, one.advisory_id, opened.get(one.advisory_id)!, view));
    }
    return summaryOn(view.day, sums.rows());
  }

  /** The exposures of the whole fleet to one advisory in a view, counted as not exploited. */
  countFlagged(deploymentIds: Iterable<string>, advisoryId: string, view: View) {
    const sums = new RiskSums();
    const { package: key } = this.#advisories.get(advisoryId)!;
    for (const id of deploymentIds) {
      const scan = this.#history.scanOn(id, view.day, view.cut);
      const place = scan?.running.findIndex(({ release }) => release.package === key) ?? -1;
      if (place < 0) continue;
      const installed = scan!.running[place]!;
      const ids = this.#advisories.affectingOn(key, installed.release.version, view.day);
      if (!ids.has(advisoryId)) continue;
      const opened = this.#openedDay(id, { advisory_id: advisoryId, installed, place }, view);
      sums.count(1, { ...this.#counted(id, advisoryId, opened, view), isExploited: false });
    }
    return sums.rows();
  }

  #counted(deploymentId: string, advisoryId: string, openedDay: number, view: View): Counted {
    const { severity } = this.#advisories.termsOn(advisoryId, view.day)!;
    const exploitedDay = this.#advisories.exploitedDay(advisoryId, view.cut);
    return {
      fix_by: fixByDay(openedDay, severity),
      accepted_until: this.#acceptances.untilOn(deploymentId, advisoryId, view.day),
      criticality: this.#history.settingsOn(deploymentId, view.day).criticality,
      severity,
      isExploited: exploitedDay !== null && exploitedDay <= view.day,
    };
  }

  /**
   * The day of the first moment from which rule 2 has held without a break. This goes back through
   * the scans and the advisory's terms, whichever of the two changed last. `earlier` ends the
   * search: what was open then, and has held since, opened when it says.
   */
  #openedDay(deploymentId: string, one: PastExposure, { day, cut }: View, earlier?: Openings): number {
    const { advisory_id, installed, place } = one;
    const { package: key } = installed.release;
    const { scans } = this.#history.of(deploymentId);
    const { terms } = this.#advisories.past(advisory_id);
    let scanPlace = lastPlace(scans, day, cut);
    let termsPlace = lastPlace(terms, day, Number.POSITIVE_INFINITY);
    let version = installed.release.version;
    for (;;) {
      const scan = scans[scanPlace]!;
      const saying: Terms = terms[termsPlace]!;
      const since = isLater(scan, saying) ? scan : saying;
      if (earlier && since.day <= earlier.day) return earlier.opened.get(advisory_id)!;
      if (since === scan) {
        scanPlace = earlierPlace(scans, scanPlace, cut);
        const before = scans[scanPlace]?.versionOf(key, place);
        if (scanPlace < 0) {
          return this.#openedBefore.get(deploymentId)?.get(advisory_id) ?? scan.day;
        }
        if (before === undefined || !saying.coverage.has(before)) return scan.day;
        version = before;
      } else {
        termsPlace -= 1;
        if (termsPlace < 0 || !terms[termsPlace]!.coverage.has(version)) return saying.day;
      }
    }
  }
}
