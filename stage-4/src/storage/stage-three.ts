/**
 * Reads the state of a stage-3 service. Its advisories were never amended or withdrawn, and no
 * risk was accepted. It kept its records in the order of their days, so what was known at some
 * time can be read only from its last day on.
 */
import type { Form } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import type { Requirement } from "../domain/model.ts";
import type { PackageKey, Range } from "../versions/index.ts";
import type { AnswerRow, InstalledRow, RecordRow, Saved, ScanRow, SettingsRow } from "./snapshot.ts";

export const STAGE_THREE_FORMAT = "exposure-state/3";

/** An advisory as the earlier services kept it. */
export interface StageThreeAdvisory {
  advisory_id: string;
  package: PackageKey;
  ranges: Range[];
  severity: number;
  likelihood: number;
  published_day: number;
  exploited_day: number | null;
}

export type StageThreeAnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", record: number, Form]
  | ["plan", day: number, Form];

export type StageThreeRecordRow = [deployment: number, criticality: number, windows: readonly number[],
  running: InstalledRow[], lastScanDay: number | null];

export interface StageThreeSaved {
  day: number;
  firstDay: number;
  teams: string[];
  releases: [key: PackageKey, version: string, day: number, yanked: boolean,
    requires: readonly Requirement[]][];
  deployments: [id: string, team: string, frozen: [from: number, until: number][]][];
  advisories: StageThreeAdvisory[];
  exposures: [deployment: number, advisory: number, openedDay: number, fixBy: number][];
  plans: [day: number, slots: number, groups: [release: number, deployments: number[]][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, StageThreeAnswerRow][];
  records: StageThreeRecordRow[];
  noted: [day: number, record: number][];
  openedBefore: [deployment: number, advisory: number, openedDay: number][];
  sums: [fixBy: number, count: number, exploited: number, weight: number][][];
  notedSums: [day: number, sums: number][];
}

/** Everything in the document was accepted before the first request of this service. */
const BEFORE = 0;

export function fromStageThree(saved: StageThreeSaved): Saved {
  const { scans, settings } = historyOf(saved);
  return {
    day: saved.day,
    accepted: 1,
    firstDay: saved.firstDay,
    knownFrom: saved.day,
    teams: saved.teams,
    releases: saved.releases,
    deployments: saved.deployments,
    advisories: saved.advisories.map((one) => [
      one.advisory_id, one.package, one.likelihood,
      [[one.published_day, BEFORE, one.ranges, one.severity]], null,
      one.exploited_day === null ? null : [one.exploited_day, BEFORE],
    ]),
    acceptances: [],
    exposures: saved.exposures.map(([place, advisory, openedDay]) => [place, advisory, openedDay]),
    plans: saved.plans,
    tokens: saved.tokens,
    completed: saved.completed.map(([caller, key, request, answer]) => [
      caller, key, request, answer satisfies AnswerRow,
    ]),
    // Each record keeps a list of its own, at the place of the record.
    lists: saved.records.map(([, , , running]) => running),
    records: saved.records.map(([deployment, criticality, windows, , lastScanDay], place): RecordRow =>
      [deployment, criticality, windows, place, lastScanDay]),
    scans,
    settings,
    openedBefore: saved.openedBefore,
    dayStarts: [],
    sums: saved.sums.map((rows) =>
      rows.map(([fixBy, count, exploited, weight]) => [fixBy, null, count, exploited, weight]),
    ),
    endedDays: saved.notedSums,
    dayCorrections: [],
    flagCorrections: [],
  };
}

/** A record was noted for a scan or for a change. What differs from the one before tells which. */
function historyOf({ records, noted }: StageThreeSaved): { scans: ScanRow[]; settings: SettingsRow[] } {
  const scans: ScanRow[] = [];
  const settings: SettingsRow[] = [];
  const latest = new Map<number, StageThreeRecordRow>();
  for (const [day, place] of noted) {
    const record = records[place]!;
    const [deployment, criticality, windows, running, lastScanDay] = record;
    const before = latest.get(deployment);
    latest.set(deployment, record);
    if (!before || before[1] !== criticality || String(before[2]) !== String(windows)) {
      settings.push([deployment, day, BEFORE, criticality, windows]);
    }
    if (lastScanDay === null) continue;
    const isSameScan = before?.[4] === lastScanDay && JSON.stringify(before[3]) === JSON.stringify(running);
    if (!isSameScan) scans.push([deployment, lastScanDay, BEFORE, day, place]);
  }
  return { scans, settings };
}
