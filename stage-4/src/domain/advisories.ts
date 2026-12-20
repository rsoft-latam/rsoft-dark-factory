/** The published advisories: as they are now, and what they covered at earlier moments. */
import { ecosystemOf, inRanges } from "../versions/index.ts";
import type { PackageKey, Range } from "../versions/index.ts";
import type { Advisory } from "./model.ts";
import { ALL, lastPlace } from "./moments.ts";
import type { Moment } from "./moments.ts";
import { lowerBound } from "./order.ts";

/** Ranges, with whether the versions asked about so far are inside them. */
export class Coverage {
  readonly ranges: readonly Range[];
  readonly #package: PackageKey;
  readonly #known = new Map<string, boolean>();

  constructor(name: PackageKey, ranges: readonly Range[]) {
    this.#package = name;
    this.ranges = ranges;
  }

  has(version: string): boolean {
    let covered = this.#known.get(version);
    if (covered === undefined) {
      covered = inRanges(ecosystemOf(this.#package), version, this.ranges);
      this.#known.set(version, covered);
    }
    return covered;
  }
}

/** What an advisory says from a moment on: from its publication or from an amendment. */
export interface Terms extends Moment {
  readonly coverage: Coverage;
  readonly severity: number;
}

/** An advisory over time. Only `flag.exploited_day` can be earlier than when it was told. */
export interface AdvisoryPast {
  readonly terms: Terms[];
  withdrawn: Moment | null;
  flag: { readonly exploited_day: number; readonly seq: number } | null;
}

export type Amendment = Partial<Pick<Advisory, "ranges" | "severity">>;

const NONE: ReadonlySet<string> = new Set();

export class Advisories {
  readonly byId = new Map<string, Advisory>();
  /** Without those that were withdrawn. */
  readonly inForce = new Map<string, Advisory>();
  readonly #past = new Map<string, AdvisoryPast>();
  readonly #idsByPackage = new Map<PackageKey, string[]>();
  /** For each package, the days on which what its advisories cover has changed. */
  readonly #changes = new Map<PackageKey, number[]>();
  /** For a package, one of those days and a version: the ids that hold until the next change. */
  readonly #holding = new Map<PackageKey, Map<number, Map<string, ReadonlySet<string>>>>();

  get(advisoryId: string): Advisory | undefined {
    return this.byId.get(advisoryId);
  }

  past(advisoryId: string): AdvisoryPast {
    return this.#past.get(advisoryId)!;
  }

  publish(advisory: Advisory, at: Moment): void {
    const { advisory_id, package: key, ranges, severity } = advisory;
    const ids = this.#idsByPackage.get(key);
    if (ids) ids.push(advisory_id);
    else this.#idsByPackage.set(key, [advisory_id]);
    const terms = [{ day: at.day, seq: at.seq, coverage: new Coverage(key, ranges), severity }];
    this.#past.set(advisory_id, { terms, withdrawn: null, flag: null });
    this.#put(advisory, at.day);
  }

  amend(advisoryId: string, { ranges, severity }: Amendment, { day, seq }: Moment): void {
    const advisory = this.byId.get(advisoryId)!;
    const { terms } = this.past(advisoryId);
    const last = terms.at(-1)!;
    const coverage = ranges ? new Coverage(advisory.package, ranges) : last.coverage;
    terms.push({ day, seq, coverage, severity: severity ?? last.severity });
    this.#put({
      ...advisory,
      ranges: ranges ?? advisory.ranges,
      severity: severity ?? advisory.severity,
      amended_day: day,
    }, day);
  }

  withdraw(advisoryId: string, { day, seq }: Moment): void {
    this.past(advisoryId).withdrawn = { day, seq };
    this.#put({ ...this.byId.get(advisoryId)!, withdrawn_day: day }, day);
  }

  /** Flags the advisory as exploited from a day on, which may lie before the flag. */
  flag(advisoryId: string, exploited_day: number, seq: number): void {
    this.past(advisoryId).flag = { exploited_day, seq };
    const advisory = { ...this.byId.get(advisoryId)!, exploited_day };
    this.byId.set(advisoryId, advisory);
    this.inForce.set(advisoryId, advisory);
  }

  /** The ids of the advisories that cover the version now. */
  affecting(name: PackageKey, version: string | undefined): ReadonlySet<string> {
    return this.affectingOn(name, version, ALL);
  }

  /** The ids of the advisories that covered the version at the end of a day. */
  affectingOn(name: PackageKey, version: string | undefined, day: number): ReadonlySet<string> {
    const changes = this.#changes.get(name);
    if (version === undefined || !changes) return NONE;
    const since = changes[lowerBound(changes, day, (one, wanted) => (one <= wanted ? -1 : 1)) - 1];
    if (since === undefined) return NONE;
    const byDay = this.#holding.get(name)!;
    let byVersion = byDay.get(since);
    if (!byVersion) byDay.set(since, (byVersion = new Map()));
    let ids = byVersion.get(version);
    if (!ids) {
      const all = this.#idsByPackage.get(name)!;
      ids = new Set(all.filter((id) => this.termsOn(id, since)?.coverage.has(version)));
      byVersion.set(version, ids);
    }
    return ids;
  }

  /** What the advisory said at the end of a day, or undefined when it covered nothing. */
  termsOn(advisoryId: string, day: number): Terms | undefined {
    const { terms, withdrawn } = this.past(advisoryId);
    if (withdrawn && withdrawn.day <= day) return undefined;
    return terms[lastPlace(terms, day, ALL)];
  }

  /** The day from which the advisory was exploited, as known from the requests before `cut`. */
  exploitedDay(advisoryId: string, cut: number): number | null {
    const { flag } = this.past(advisoryId);
    return flag && flag.seq < cut ? flag.exploited_day : null;
  }

  #put(advisory: Advisory, day: number): void {
    const { advisory_id, withdrawn_day, package: key } = advisory;
    this.byId.set(advisory_id, advisory);
    if (withdrawn_day === null) this.inForce.set(advisory_id, advisory);
    else this.inForce.delete(advisory_id);
    this.#noteChange(key, day);
  }

  /** What was worked out from this day on is no longer right. */
  #noteChange(name: PackageKey, day: number): void {
    let changes = this.#changes.get(name);
    if (!changes) this.#changes.set(name, (changes = []));
    const place = lowerBound(changes, day, (one, wanted) => one - wanted);
    if (changes[place] !== day) changes.splice(place, 0, day);
    let byDay = this.#holding.get(name);
    if (!byDay) this.#holding.set(name, (byDay = new Map()));
    for (const since of byDay.keys()) if (since >= day) byDay.delete(since);
  }
}
