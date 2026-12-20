/**
 * Reads the state of a stage-1 service. Its document is that of a stage-2 service without what
 * came with stage 2: every package is in `plain`, nothing is yanked and no deployment is frozen.
 */
import { packageKey } from "../versions/index.ts";
import type { StageThreeAdvisory } from "./stage-three.ts";
import type { StageTwoAnswerRow, StageTwoSaved } from "./stage-two.ts";

export const STAGE_ONE_FORMAT = "exposure-state/1";

type StageOneAnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", place: number, criticality: number, windows: readonly number[],
      releases: number[], lastScanDay: number | null]
  | ["plan", day: number];

interface StageOneSaved
  extends Omit<StageTwoSaved, "releases" | "deployments" | "plans" | "completed"> {
  releases: [name: string, version: string, day: number][];
  deployments: [id: string, team: string, criticality: number, windows: readonly number[],
    releases: number[], lastScanDay: number | null][];
  plans: [day: number, slots: number, upgrades: [deployment: number, release: number][]][];
  completed: [caller: string, key: string, request: string, StageOneAnswerRow][];
}

export function fromStageOne(saved: StageOneSaved): StageTwoSaved {
  return {
    ...saved,
    releases: saved.releases.map(([name, version, day]) => [inPlain(name), version, day, false]),
    deployments: saved.deployments.map((row) => [...row, []]),
    advisories: saved.advisories.map((one): StageThreeAdvisory => ({ ...one, package: inPlain(one.package) })),
    plans: saved.plans.map(([day, slots, upgrades]) => [day, slots, groupsOf(upgrades)]),
    completed: saved.completed.map(([caller, key, request, answer]) => [
      caller, key, request, answerRow(answer),
    ]),
  };
}

/** A group for each upgrade keeps them in the order they were answered in. */
function groupsOf(upgrades: [deployment: number, release: number][]) {
  return upgrades.map(([place, release]): [number, number[]] => [release, [place]]);
}

/** The answer keeps the form it had, so that a retry gets exactly the same. */
function answerRow(row: StageOneAnswerRow): StageTwoAnswerRow {
  switch (row[0]) {
    case "json":
      return row;
    case "plan":
      return ["plan", row[1], "stage-1"];
    case "deployment": {
      const [kind, place, criticality, windows, releases, lastScanDay] = row;
      return [kind, place, criticality, windows, releases, lastScanDay, "stage-1"];
    }
  }
}

function inPlain(name: string) {
  return packageKey("plain", name);
}
