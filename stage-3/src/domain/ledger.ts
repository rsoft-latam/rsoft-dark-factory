/** The completed requests of section 12: what each caller's key was used for, and the answer. */
import { createHash } from "node:crypto";
import type { Answer } from "./answers.ts";
import { Refusal } from "./refusal.ts";

export interface Completed {
  readonly caller: string;
  readonly key: string;
  /** Identifies the path and body the key was used with: see `identifyRequest`. */
  readonly request: string;
  readonly answer: Answer;
}

export class Ledger {
  /** In the order they were completed. Only grows. */
  readonly all: Completed[] = [];
  readonly #byCaller = new Map<string, Map<string, Completed>>();

  add(completed: Completed): void {
    let keys = this.#byCaller.get(completed.caller);
    if (!keys) this.#byCaller.set(completed.caller, (keys = new Map()));
    keys.set(completed.key, completed);
    this.all.push(completed);
  }

  /** The answer already given to this request, or undefined when the key is new. */
  answerTo(caller: string, key: string, request: string): Answer | undefined {
    const completed = this.#byCaller.get(caller)?.get(key);
    if (!completed) return undefined;
    if (completed.request !== request) {
      throw new Refusal("idempotency_key_reuse", "the key was used for a different request");
    }
    return completed.answer;
  }
}

/** Equal for two requests exactly when they have the same path and the same JSON value as body. */
export function identifyRequest(path: readonly string[], body: unknown): string {
  return createHash("sha256").update(JSON.stringify([path, sorted(body)])).digest("base64url");
}

/** The value with the fields of every object as name-ordered pairs, so that their order is lost. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return { fields: fields.map(([name, one]) => [name, sorted(one)]) };
}
