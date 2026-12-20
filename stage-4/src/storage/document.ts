/**
 * The document of section 13: a snapshot as a text, sealed with its digest. Another program
 * may parse the document and write it again, but not change it: the seal no longer fits then.
 * The documents of stages 1 to 3 are sealed in the same way and read as well.
 */
import { createHash } from "node:crypto";
import { readSnapshot, writeSnapshot } from "./snapshot.ts";
import type { Saved, State } from "./snapshot.ts";
import { STAGE_ONE_FORMAT, fromStageOne } from "./stage-one.ts";
import { STAGE_THREE_FORMAT, fromStageThree } from "./stage-three.ts";
import { STAGE_TWO_FORMAT, fromStageTwo } from "./stage-two.ts";

const FORMAT = "exposure-state/4";
/** How the state of each service, by the format of its document, becomes one of this service. */
const READERS = new Map<unknown, (saved: any) => Saved>([
  [FORMAT, (saved) => saved],
  [STAGE_THREE_FORMAT, fromStageThree],
  [STAGE_TWO_FORMAT, (saved) => fromStageThree(fromStageTwo(saved))],
  [STAGE_ONE_FORMAT, (saved) => fromStageThree(fromStageTwo(fromStageOne(saved)))],
]);
const FIELDS = ["format", "seal", "state"];

/** Thrown for a document this service did not write. */
export class ForeignDocument extends Error {}

export function writeDocument(state: State): string {
  const text = writeSnapshot(state);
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
  const read = READERS.get(format);
  if (!read) throw new ForeignDocument("the document's format is unknown");
  if (typeof state !== "string" || seal !== sealOf(String(format), state)) {
    throw new ForeignDocument("the document was changed after it was exported");
  }
  try {
    return readSnapshot(read(JSON.parse(state)));
  } catch (error) {
    throw new ForeignDocument(`the state cannot be read: ${error}`);
  }
}

function sealOf(format: string, text: string): string {
  return createHash("sha256").update(`${format}\n${text}`).digest("base64url");
}
