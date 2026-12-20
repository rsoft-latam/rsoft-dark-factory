/**
 * The whole state as plain rows, and back. In a row a release, a deployment, an advisory, a list of
 * what runs, a record of a deployment and a list of sums are each their place in the list of their
 * kind. Lists, records and sums are named from several rows but kept once.
 */
import type { Advisories } from "../domain/advisories.ts";
import type { Answer, Form } from "../domain/answers.ts";
import { planAnswer } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import { Fleet, restoreScan } from "../domain/fleet.ts";
import { Scan } from "../domain/history.ts";
import type { Settings } from "../domain/history.ts";
import { Ledger } from "../domain/ledger.ts";
import type { Completed } from "../domain/ledger.ts";
import type {
  Advisory, DeploymentRecord, Installed, Plan, Release, Requirement,
} from "../domain/model.ts";
import { ALL } from "../domain/moments.ts";
import { fixByDay } from "../domain/exposures.ts";
import type { DueSum } from "../domain/risk-sums.ts";
import type { PackageKey, Range } from "../versions/index.ts";

export interface State {
  readonly fleet: Fleet;
  readonly ledger: Ledger;
}

/** A release's place, with the version as the scan wrote it when that is not as released. */
export type InstalledRow = number | [place: number, written: string];

export type RecordRow = [deployment: number, criticality: number, windows: readonly number[],
  list: number, lastScanDay: number | null];

export type ScanRow = [deployment: number, day: number, seq: number, received: number, list: number];

export type SettingsRow = [deployment: number, day: number, seq: number, criticality: number,
  windows: readonly number[]];

export type AnswerRow =
  | ["json", status: number, value: object]
  | ["deployment", record: number, Form]
  | ["plan", day: number, Form];

type TermsRow = [day: number, seq: number, ranges: readonly Range[], severity: number];

type SumRow = [fixBy: number, acceptedUntil: number | null, count: number, exploited: number,
  weight: number];

export interface Saved {
  day: number;
  /** How many requests were accepted. */
  accepted: number;
  /** The first day that can be read, and the first one for which `known` can. */
  firstDay: number;
  knownFrom: number;
  teams: string[];
  releases: [key: PackageKey, version: string, day: number, yanked: boolean,
    requires: readonly Requirement[]][];
  deployments: [id: string, team: string, frozen: [from: number, until: number][]][];
  advisories: [id: string, key: PackageKey, likelihood: number, terms: TermsRow[],
    withdrawn: [day: number, seq: number] | null, flag: [exploitedDay: number, seq: number] | null][];
  acceptances: [deployment: number, advisory: number, from: number, until: number][];
  /** The open exposures. */
  exposures: [deployment: number, advisory: number, openedDay: number][];
  plans: [day: number, slots: number, groups: [release: number, deployments: number[]][]][];
  tokens: [Caller, digest: string][];
  completed: [caller: string, key: string, request: string, AnswerRow][];
  lists: InstalledRow[][];
  records: RecordRow[];
  /** In the order they were accepted, like the settings. */
  scans: ScanRow[];
  settings: SettingsRow[];
  /** Exposures that were open before the first day. */
  openedBefore: [deployment: number, advisory: number, openedDay: number][];
  dayStarts: [day: number, seq: number][];
  sums: SumRow[][];
  endedDays: [day: number, sums: number][];
  dayCorrections: [day: number, seq: number, open: number, overdue: number, exploited: number,
    risk: number][];
  flagCorrections: [seq: number, from: number, to: number, SumRow[]][];
}

type GrowingPart = "lists" | "records" | "scans" | "settings" | "completed";

/** The whole state as one JSON text. */
export function writeSnapshot(state: State): string {
  let writer = writers.get(state);
  if (!writer) writers.set(state, (writer = new SnapshotWriter(state)));
  return writer.write();
}

const writers = new WeakMap<State, SnapshotWriter>();

/**
 * Writes one state again and again. Answers, records and scans never change once they are there,
 * so their rows are kept as text, and only new ones are written.
 */
class SnapshotWriter {
  readonly #state: State;
  readonly #deploymentPlace: ReadonlyMap<string, number>;
  readonly #releasePlace = new Map<Release, number>();
  readonly #listPlace = new Map<readonly Installed[], number>();
  readonly #recordPlace = new Map<DeploymentRecord, number>();
  readonly #lists = new GrowingRows((running: readonly Installed[], place): InstalledRow[] => {
    this.#listPlace.set(running, place);
    return running.map(({ release, written }) => {
      const released = this.#releasePlace.get(release)!;
      return written === release.version ? released : [released, written];
    });
  });
  readonly #records = new GrowingRows((one: DeploymentRecord, place): RecordRow => {
    this.#recordPlace.set(one, place);
    return [
      this.#deploymentPlace.get(one.deployment_id)!, one.criticality, one.windows,
      this.#listPlace.get(one.running) ?? NOTHING_RUNS, one.last_scan_day,
    ];
  });
  readonly #scans = new GrowingRows((one: Scan): ScanRow => [
    this.#deploymentPlace.get(one.deployment_id)!, one.day, one.seq, one.received,
    this.#listPlace.get(one.running)!,
  ]);
  readonly #settings = new GrowingRows((one: Settings): SettingsRow => [
    this.#deploymentPlace.get(one.deployment_id)!, one.day, one.seq, one.criticality, one.windows,
  ]);
  readonly #completed = new GrowingRows(
    (one: Completed): [string, string, string, AnswerRow] => [
      one.caller, one.key, one.request, this.#answerRow(one.answer),
    ],
  );

  constructor(state: State) {
    this.#state = state;
    this.#deploymentPlace = new Map(
      [...state.fleet.deployments.keys()].map((id, place) => [id, place]),
    );
  }

  write(): string {
    const { fleet, ledger } = this.#state;
    const { published } = fleet.catalog;
    for (let i = this.#releasePlace.size; i < published.length; i++) {
      this.#releasePlace.set(published[i]!, i);
    }
    // Each part names places in those before it.
    const growing: Record<GrowingPart, string> = {
      lists: this.#lists.text(fleet.history.lists),
      records: this.#records.text(fleet.history.records),
      scans: this.#scans.text(fleet.history.scans),
      settings: this.#settings.text(fleet.history.settings),
      completed: this.#completed.text(ledger.all),
    };
    const parts = Object.entries(growing).map(([name, text]) => `,"${name}":${text}`);
    return `${JSON.stringify(this.#changingRows()).slice(0, -1)}${parts.join("")}}`;
  }

  #changingRows(): Omit<Saved, GrowingPart> {
    const { fleet } = this.#state;
    const { history, daySums } = fleet;
    const placeOf = (id: string) => this.#deploymentPlace.get(id)!;
    const advisoryPlace = new Map(
      [...fleet.advisories.byId.keys()].map((id, place) => [id, place]),
    );
    const sums = [...new Set(daySums.ended.map(({ rows }) => rows))];
    const sumsPlace = new Map(sums.map((one, place) => [one, place]));
    return {
      day: fleet.day,
      accepted: fleet.accepted,
      firstDay: history.firstDay,
      knownFrom: history.knownFrom,
      teams: [...fleet.teams],
      releases: fleet.catalog.published.map((one) => [
        one.package, one.version, one.day, one.yanked, one.requires,
      ]),
      deployments: Array.from(fleet.deployments.values(), (one) => [
        one.deployment_id, one.team_id, one.frozen.map(({ from, until }) => [from, until]),
      ]),
      advisories: Array.from(fleet.advisories.byId.values(), (one) => {
        const { terms, withdrawn, flag } = fleet.advisories.past(one.advisory_id);
        return [
          one.advisory_id, one.package, one.likelihood,
          terms.map(({ day, seq, coverage, severity }) => [day, seq, coverage.ranges, severity]),
          withdrawn && [withdrawn.day, withdrawn.seq], flag && [flag.exploited_day, flag.seq],
        ];
      }),
      acceptances: fleet.acceptances.all.map((one) => [
        placeOf(one.deployment_id), advisoryPlace.get(one.advisory_id)!, one.from, one.until,
      ]),
      exposures: fleet.exposures.all(fleet.day).map((one) => [
        placeOf(one.deployment_id), advisoryPlace.get(one.advisory_id)!, one.opened_day,
      ]),
      plans: Array.from(fleet.plans.values(), (plan) => [
        plan.day, plan.slots,
        plan.groups.map((group) => [
          this.#releasePlace.get(fleet.catalog.find(group.package, group.version)!)!,
          group.deployment_ids.map(placeOf),
        ]),
      ]),
      tokens: fleet.callers.given(),
      openedBefore: Array.from(fleet.past.openedBefore(), ([id, advisory, day]) => [
        placeOf(id), advisoryPlace.get(advisory)!, day,
      ]),
      dayStarts: history.dayStarts.map(({ day, seq }) => [day, seq]),
      sums: sums.map((rows) => rows.map(sumRow)),
      endedDays: daySums.ended.map(({ day, rows }) => [day, sumsPlace.get(rows)!]),
      dayCorrections: daySums.dayCorrections.map(({ seq, change }) => [
        change.day, seq, change.open_exposures, change.overdue, change.exploited_open, change.risk,
      ]),
      flagCorrections: daySums.flagCorrections.map(({ seq, from, to, rows }) => [
        seq, from, to, rows.map(sumRow),
      ]),
    };
  }

  #answerRow({ status, body }: Answer): AnswerRow {
    if (body.kind === "json") return ["json", status, body.value];
    if (body.kind === "plan") return ["plan", body.plan.day, body.form];
    return ["deployment", this.#recordPlace.get(body.record)!, body.form];
  }
}

/** Stands for the list of a deployment that was never scanned. */
const NOTHING_RUNS = -1;

function sumRow(one: DueSum): SumRow {
  return [one.fix_by, one.accepted_until, one.count, one.exploited, one.weight];
}

function dueSum([fix_by, accepted_until, count, exploited, weight]: SumRow): DueSum {
  return { fix_by, accepted_until, count, exploited, weight };
}

/** The JSON text of a list that only grows. A row is written once. */
class GrowingRows<Thing> {
  readonly #rowOf: (thing: Thing, place: number) => unknown;
  #written = 0;
  #text = "";

  constructor(rowOf: (thing: Thing, place: number) => unknown) {
    this.#rowOf = rowOf;
  }

  text(things: readonly Thing[]): string {
    if (things.length > this.#written) {
      const first = this.#written;
      const rows = things.slice(first).map((thing, i) => this.#rowOf(thing, first + i));
      this.#text += (first > 0 ? "," : "") + JSON.stringify(rows).slice(1, -1);
      this.#written = things.length;
    }
    return `[${this.#text}]`;
  }
}

export function readSnapshot(saved: Saved): State {
  const idOf = saved.deployments.map(([id]) => id);
  const fleet = new Fleet(
    saved.teams,
    saved.deployments.map(([deployment_id, team_id]) => ({
      deployment_id, team_id, criticality: 1, windows: [],
    })),
    { firstDay: saved.firstDay, knownFrom: saved.knownFrom },
  );
  fleet.day = saved.day;
  fleet.accepted = saved.accepted;
  for (const [key, version, day, yanked, requires] of saved.releases) {
    fleet.catalog.add({ package: key, version, day, yanked, requires });
  }
  for (const row of saved.advisories) restoreAdvisory(fleet.advisories, row);
  for (const [caller, digest] of saved.tokens) fleet.callers.give(caller, digest);
  for (const [place, advisory, from, until] of saved.acceptances) {
    const advisory_id = saved.advisories[advisory]![0];
    fleet.acceptances.add({ deployment_id: idOf[place]!, advisory_id, from, until });
  }

  const records = restoreHistory(fleet, saved, idOf);
  saved.deployments.forEach(([id, , frozen]) => {
    const deployment = fleet.deployments.get(id)!;
    deployment.frozen = frozen.map(([from, until]) => ({ from, until }));
    const { criticality, windows } = fleet.history.settingsOn(id, saved.day);
    deployment.criticality = criticality;
    deployment.windows = windows;
    const scan = fleet.history.scanOn(id, saved.day, ALL);
    if (scan) restoreScan(deployment, scan);
  });
  for (const [place, advisory, openedDay] of saved.openedBefore) {
    fleet.past.noteOpenedBefore(idOf[place]!, saved.advisories[advisory]![0], openedDay);
  }
  for (const [place, advisory, opened_day] of saved.exposures) {
    const { deployment_id, packages } = fleet.deployments.get(idOf[place]!)!;
    const { advisory_id, package: key, severity } = fleet.advisories.get(saved.advisories[advisory]![0])!;
    fleet.exposures.restore({
      deployment_id, advisory_id, package: key, version: packages.get(key)!, opened_day,
      fix_by: fixByDay(opened_day, severity),
      accepted_until: fleet.acceptances.untilOn(deployment_id, advisory_id, saved.day),
    });
  }
  restoreDaySums(fleet, saved);

  const releases = fleet.catalog.published;
  for (const [day, slots, groups] of saved.plans) {
    const plan: Plan = {
      day, slots,
      groups: groups.map(([release, places]) => ({
        package: releases[release]!.package,
        version: releases[release]!.version,
        deployment_ids: places.map((place) => idOf[place]!),
      })),
    };
    fleet.plans.set(day, plan);
  }

  const answerOf = (row: AnswerRow): Answer => {
    if (row[0] === "json") return { status: row[1], body: { kind: "json", value: row[2] } };
    if (row[0] === "plan") return planAnswer(fleet.plans.get(row[1])!, row[2]);
    return { status: 200, body: { kind: "deployment", record: records[row[1]]!, form: row[2] } };
  };
  const ledger = new Ledger();
  for (const [caller, key, request, row] of saved.completed) {
    ledger.add({ caller, key, request, answer: answerOf(row) });
  }
  return { fleet, ledger };
}

function restoreAdvisory(advisories: Advisories, row: Saved["advisories"][number]): void {
  const [advisory_id, key, likelihood, terms, withdrawn, flag] = row;
  const [published_day, , ranges, severity] = terms[0]!;
  const published: Advisory = {
    advisory_id, package: key, ranges, severity, likelihood, published_day,
    exploited_day: null, amended_day: null, withdrawn_day: null,
  };
  advisories.publish(published, { day: published_day, seq: terms[0]![1] });
  let [, , latestRanges] = terms[0]!;
  for (const [day, seq, newRanges, newSeverity] of terms.slice(1)) {
    // Ranges that stay the same share what is known about them.
    const isSame = JSON.stringify(newRanges) === JSON.stringify(latestRanges);
    advisories.amend(
      advisory_id,
      { ranges: isSame ? undefined : newRanges, severity: newSeverity },
      { day, seq },
    );
    latestRanges = newRanges;
  }
  if (flag) advisories.flag(advisory_id, flag[0], flag[1]);
  if (withdrawn) advisories.withdraw(advisory_id, { day: withdrawn[0], seq: withdrawn[1] });
}

/** Puts back what ran when and how deployments were set up. Returns the records of answers. */
function restoreHistory(fleet: Fleet, saved: Saved, idOf: readonly string[]): DeploymentRecord[] {
  const { history } = fleet;
  const releases = fleet.catalog.published;
  const asReleased = releases.map((one) => fleet.catalog.install(one, one.version));
  for (const rows of saved.lists) {
    history.lists.push(rows.map((one): Installed =>
      Array.isArray(one) ? fleet.catalog.install(releases[one[0]]!, one[1]) : asReleased[one]!,
    ));
  }
  for (const [place, criticality, windows, list, last_scan_day] of saved.records) {
    const { deployment_id, team_id } = fleet.deployments.get(idOf[place]!)!;
    const running = history.lists[list] ?? [];
    history.records.push({ deployment_id, team_id, criticality, windows, running, last_scan_day });
  }
  for (const [place, day, seq, received, list] of saved.scans) {
    history.addScan(new Scan(idOf[place]!, { day, seq }, received, history.lists[list]!));
  }
  for (const [place, day, seq, criticality, windows] of saved.settings) {
    history.addSettings({ deployment_id: idOf[place]!, day, seq, criticality, windows });
  }
  for (const [day, seq] of saved.dayStarts) history.dayStarts.push({ day, seq });
  return history.records;
}

function restoreDaySums({ daySums, history }: Fleet, saved: Saved): void {
  for (const { day } of history.scans) daySums.turnOn(day);
  const sums = saved.sums.map((rows) => rows.map(dueSum));
  for (const [day, place] of saved.endedDays) daySums.end(day, sums[place]!);
  for (const [day, seq, open_exposures, overdue, exploited_open, risk] of saved.dayCorrections) {
    daySums.correctDay({ seq, change: { day, open_exposures, overdue, exploited_open, risk } });
  }
  for (const [seq, from, to, rows] of saved.flagCorrections) {
    daySums.flagCorrections.push({ seq, from, to, rows: rows.map(dueSum) });
  }
}
