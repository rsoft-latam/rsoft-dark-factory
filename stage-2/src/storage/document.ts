/**
 * The document of section 13: a snapshot as a text, sealed with its digest. Another program
 * may parse the document and write it again, but not change it: the seal no longer fits then.
 */
import { createHash } from "node:crypto";
import { readSnapshot, writeSnapshot } from "./snapshot.ts";
import type { State } from "./snapshot.ts";

const FORMAT = "exposure-state/1";
const FIELDS = ["format", "seal", "state"];

/** Thrown for a document this service did not write. */
export class ForeignDocument extends Error {}

export function writeDocument(state: State): string {
  const text = writeSnapshot(state);
  return JSON.stringify({ format: FORMAT, seal: sealOf(text), state: text });
}

export function readDocument(document: unknown): State {
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new ForeignDocument("the document is not an object");
  }
  if (Object.keys(document).sort().join() !== FIELDS.join()) {
    throw new ForeignDocument("the document's fields are not those of an export");
  }
  const { format, seal, state } = document as Record<string, unknown>;
  if (format !== FORMAT) throw new ForeignDocument("the document's format is unknown");
  if (typeof state !== "string" || seal !== sealOf(state)) {
    throw new ForeignDocument("the document was changed after it was exported");
  }
  return readSnapshot(state);
}

function sealOf(text: string): string {
  return createHash("sha256").update(`${FORMAT}\n${text}`).digest("base64url");
}
