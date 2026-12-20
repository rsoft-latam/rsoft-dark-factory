/**
 * The document of section 13: a snapshot as a text, sealed with its digest. Another program
 * may parse the document and write it again, but not change it: the seal no longer fits then.
 * The document of a stage-1 service is sealed in the same way and read as well.
 */
import { createHash } from "node:crypto";
import { readSnapshot, writeSnapshot } from "./snapshot.ts";
import type { State } from "./snapshot.ts";
import { STAGE_ONE_FORMAT, fromStageOne } from "./stage-one.ts";

const FORMAT = "exposure-state/2";
const FIELDS = ["format", "seal", "state"];

/** Thrown for a document this service did not write. */
export class ForeignDocument extends Error {}

export function writeDocument(state: State): string {
  const text = JSON.stringify(writeSnapshot(state));
  return JSON.stringify({ format: FORMAT, seal: sealOf(FORMAT, text), state: text });
}

export function readDocument(document: unknown): State {
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new ForeignDocument("the document is not an object");
  }
  if (Object.keys(document).sort().join() !== FIELDS.join()) {
    throw new ForeignDocument("the document's fields are not those of an export");
  }
  const { format, seal, state } = document as Record<string, unknown>;
  if (format !== FORMAT && format !== STAGE_ONE_FORMAT) {
    throw new ForeignDocument("the document's format is unknown");
  }
  if (typeof state !== "string" || seal !== sealOf(format, state)) {
    throw new ForeignDocument("the document was changed after it was exported");
  }
  const saved = JSON.parse(state);
  return readSnapshot(format === FORMAT ? saved : fromStageOne(saved));
}

function sealOf(format: string, text: string): string {
  return createHash("sha256").update(`${format}\n${text}`).digest("base64url");
}
