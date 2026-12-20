/**
 * The service behind its HTTP interface: the fleet, the completed requests and the journal kept
 * in step. Every method runs to its end without giving way, so requests never interleave.
 */
import type { Answer } from "../domain/answers.ts";
import { refusalAnswer } from "../domain/answers.ts";
import type { Caller } from "../domain/callers.ts";
import { callerName, digestToken } from "../domain/callers.ts";
import type { Command } from "../domain/commands.ts";
import { decide } from "../domain/decide.ts";
import type { Effect } from "../domain/effects.ts";
import { applyEffect } from "../domain/effects.ts";
import type { NewDeployment } from "../domain/fleet.ts";
import { Fleet } from "../domain/fleet.ts";
import type { Planning } from "../domain/planning.ts";
import { Refusal } from "../domain/refusal.ts";
import { ForeignDocument, readDocument, writeDocument } from "../storage/document.ts";
import type { Journal } from "../storage/journal.ts";
import type { State } from "../storage/snapshot.ts";
import { Ledger } from "../domain/ledger.ts";

/** A request that was decided, as the journal keeps it. */
type Entry = {
  readonly caller: string;
  readonly key: string;
  readonly request: string;
} & ({ readonly effect: Effect } | { readonly refused: Answer });

export interface Submission {
  readonly caller: Caller;
  readonly key: string;
  /** Identifies path and body: see `identifyRequest`. */
  readonly request: string;
  readonly command: Command;
}

export interface Setup {
  readonly teams: readonly { readonly team_id: string; readonly token: string }[];
  readonly deployments: readonly NewDeployment[];
  readonly feed_token: string;
  readonly scanner_token: string;
  readonly ops_token: string;
}

export class Service {
  readonly #journal: Journal;
  readonly #planning: Planning;
  /** Results that stay right until the state changes: see `untilChange`. */
  readonly #results = new Map<string, unknown>();
  /** Null after a failure, until the journal has been read again. */
  #state: State | null = null;

  /** Takes up the state the journal holds. */
  constructor(journal: Journal, planning: Planning) {
    this.#journal = journal;
    this.#planning = planning;
    // Most of the document never changes again: written now, it is ready for the first export.
    this.export();
  }

  get fleet(): Fleet {
    return this.#current.fleet;
  }

  get #current(): State {
    this.#state ??= this.#readJournal();
    return this.#state;
  }

  /** Carries out a request that changes state, or repeats the answer it already got. */
  submit({ caller, key, request, command }: Submission): Answer {
    const name = callerName(caller);
    const repeated = this.#current.ledger.answerTo(name, key, request);
    if (repeated) return repeated;
    const entry: Entry = { caller: name, key, request, ...this.#decide(command) };
    this.#journal.append(entry);
    this.#results.clear();
    try {
      return complete(this.#current, entry);
    } catch (error) {
      this.#undo();
      throw error;
    }
  }

  reset(setup: Setup): void {
    const fleet = new Fleet(setup.teams.map((one) => one.team_id), setup.deployments);
    fleet.callers.give({ role: "feed" }, digestToken(setup.feed_token));
    fleet.callers.give({ role: "scanner" }, digestToken(setup.scanner_token));
    fleet.callers.give({ role: "ops" }, digestToken(setup.ops_token));
    for (const { team_id, token } of setup.teams) {
      fleet.callers.give({ role: "team", team_id }, digestToken(token));
    }
    const beginning = fleet.accept(0);
    for (const deployment of fleet.deployments.values()) fleet.setUp(deployment, {}, beginning);
    this.#replace({ fleet, ledger: new Ledger() });
  }

  /** The state as a document, in UTF-8. */
  export(): Buffer {
    return this.untilChange("export", () => Buffer.from(writeDocument(this.#current)));
  }

  /** To be called when no request is waiting. */
  atRest(): void {
    this.#planning.renewBudget();
  }

  /** Computes a result once and gives it again until the state changes. */
  untilChange<Result>(name: string, compute: () => Result): Result {
    if (!this.#results.has(name)) this.#results.set(name, compute());
    return this.#results.get(name) as Result;
  }

  import(document: unknown): void {
    try {
      this.#replace(readDocument(document));
    } catch (error) {
      if (error instanceof ForeignDocument) throw new Refusal("validation_failed", error.message);
      throw error;
    }
  }

  #decide(command: Command): { effect: Effect } | { refused: Answer } {
    try {
      return { effect: decide(this.fleet, command, this.#planning) };
    } catch (error) {
      if (error instanceof Refusal) return { refused: refusalAnswer(error) };
      throw error;
    }
  }

  /**
   * Goes back to before a request that failed half way, which only a defect can cause. The request
   * counts as never made. Should this fail as well, the next request reads the journal again.
   */
  #undo(): void {
    this.#state = null;
    this.#journal.dropLast();
    this.#state = this.#readJournal();
  }

  /** The state after every entry, or that of an empty service for a new journal. */
  #readJournal(): State {
    let state: State | null = null;
    for (const { text, isFirst, isLast } of this.#journal.open()) {
      const line = JSON.parse(text);
      if (isFirst) {
        state = readDocument(line);
        continue;
      }
      try {
        complete(state!, line as Entry);
      } catch (error) {
        // Answers are sent after the entry was carried out, so nobody got one to a last entry that
        // fails. Any other one was answered: to go on without it would break a promise.
        if (!isLast) throw error;
        console.error("the last request of the journal cannot be carried out and is dropped:", error);
        this.#journal.dropLast();
        return this.#readJournal();
      }
    }
    if (state) return state;
    state = { fleet: new Fleet([], []), ledger: new Ledger() };
    this.#journal.replace(writeDocument(state));
    return state;
  }

  #replace(state: State): void {
    const document = writeDocument(state);
    this.#journal.replace(document);
    this.#results.clear();
    this.#state = state;
    this.untilChange("export", () => Buffer.from(document));
  }
}

/** Carries out an entry. If this throws, the state can be anything between before and after. */
function complete({ fleet, ledger }: State, entry: Entry): Answer {
  const { caller, key, request } = entry;
  const answer = "effect" in entry ? applyEffect(fleet, entry.effect) : entry.refused;
  ledger.add({ caller, key, request, answer });
  return answer;
}
