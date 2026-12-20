/** Who may call the service, and the tokens they prove it with. */
import { createHash } from "node:crypto";
import type { Deployment } from "./model.ts";

export type Caller =
  | { readonly role: "feed" | "scanner" | "ops" }
  | { readonly role: "team"; readonly team_id: string };

/** A name for the caller that stays the same when it gets a new token. */
export function callerName(caller: Caller): string {
  return caller.role === "team" ? `team/${caller.team_id}` : caller.role;
}

/** Whether a deployment exists for this caller: another team's does not. */
export function maySee(caller: Caller, deployment: Deployment): boolean {
  return caller.role !== "team" || caller.team_id === deployment.team_id;
}

/** Tokens are kept, on disk too, only as digests: a token is never needed back. */
export function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

export class Callers {
  /** The digest of each caller's current token, by caller name. */
  readonly #current = new Map<string, string>();
  /** Every token digest a caller holds or has held, with that caller. */
  readonly #held = new Map<string, Caller>();

  /** Gives the caller a token. Its old one stops working and stays taken. */
  give(caller: Caller, tokenDigest: string): void {
    this.#current.set(callerName(caller), tokenDigest);
    this.#held.set(tokenDigest, caller);
  }

  isTaken(tokenDigest: string): boolean {
    return this.#held.has(tokenDigest);
  }

  withToken(token: string): Caller | undefined {
    const digest = digestToken(token);
    const caller = this.#held.get(digest);
    return caller && this.#current.get(callerName(caller)) === digest ? caller : undefined;
  }

  /** Every token given, oldest first: giving them again in order restores the callers. */
  given(): [Caller, string][] {
    return [...this.#held].map(([digest, caller]) => [caller, digest]);
  }
}
