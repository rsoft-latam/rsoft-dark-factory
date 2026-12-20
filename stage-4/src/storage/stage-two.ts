/**
 * Reads the state of a stage-2 service. It kept no history: the past begins on the highest day
 * it had accepted, with the fleet as it was then. Its releases require nothing.
 */
import type { Caller } from "../domain/callers.ts";
import type { Form } from "../domain/answers.ts";
import type { PackageKey } from "../versions/index.ts";
import type { InstalledRow } from "./snapshot.ts";
import type {
  StageThreeAdvisory, StageThreeAnswerRow, StageThreeRecordRow, StageThreeSaved,
} from "./stage-three.ts";

export const STAGE_TWO_FORMAT = "exposure-state/2";

export type StageTwoAnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", place: number, criticality: number, windows: readonly number[],
      running: InstalledRow[], lastScanDay: number | null, Form]
  | ["plan", day: number, Form];

export interface StageTwoSaved {
  day: number;
  teams: string[];
  releases: [key: PackageKey, version: string, day: number, yanked: boolean][];
  deployments: [id: string, team: string, criticality: number, windows: readonly number[],
    running: InstalledRow[], lastScanDay: number | null, frozen: [from: number, until: number][]][];
  advisories: StageThreeAdvisory[];
  exposures: [deployment: number, advisory: string, openedDay: number, fixBy: number][];
  plans: [day: number, slots: number, groups: [release: number, deployments: number[]][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, StageTwoAnswerRow][];
}

export function fromStageTwo(saved: StageTwoSaved): StageThreeSaved {
  const records = saved.deployments.map(
    ([, , criticality, windows, running, lastScanDay], place): StageThreeRecordRow =>
      [place, criticality, windows, running, lastScanDay],
  );
  const placeOf = new Map(saved.advisories.map((one, place) => [one.advisory_id, place]));
  /** Answers about deployments add their records to those of the present. */
  const answerRow = (row: StageTwoAnswerRow): StageThreeAnswerRow => {
    if (row[0] !== "deployment") return row;
    const [, place, criticality, windows, running, lastScanDay, form] = row;
    records.push([place, criticality, windows, running, lastScanDay]);
    return ["deployment", records.length - 1, form];
  };
  return {
    day: saved.day,
    firstDay: saved.day,
    teams: saved.teams,
    releases: saved.releases.map(([key, version, day, yanked]) => [key, version, day, yanked, []]),
    deployments: saved.deployments.map(([id, team, , , , , frozen]) => [id, team, frozen]),
    advisories: saved.advisories,
    exposures: saved.exposures.map(([place, advisory, openedDay, fixBy]) => [
      place, placeOf.get(advisory)!, openedDay, fixBy,
    ]),
    completed: saved.completed.map(([caller, key, request, answer]) => [
      caller, key, request, answerRow(answer),
    ]),
    records,
    noted: saved.deployments.map((_, place) => [saved.day, place]),
    openedBefore: saved.exposures.map(([place, advisory, openedDay]) => [
      place, placeOf.get(advisory)!, openedDay,
    ]),
    sums: [],
    notedSums: [],
    plans: saved.plans,
    tokens: saved.tokens,
  };
}
