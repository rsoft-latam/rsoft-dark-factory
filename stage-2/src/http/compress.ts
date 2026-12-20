/**
 * Compresses large answers for clients that accept gzip. A plan can have thousands of upgrades
 * that differ little: compressing it takes less time than sending it.
 */
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { constants, gzipSync } from "node:zlib";

const SMALLEST = 64 * 1024;
/** Beyond this, compressing would keep the other requests waiting for too long. */
const LARGEST = 4 * 1024 * 1024;

export interface Encoded {
  readonly bytes: Buffer;
  readonly headers: OutgoingHttpHeaders;
}

export function encode(bytes: Buffer, requested: IncomingHttpHeaders): Encoded {
  if (bytes.length < SMALLEST || bytes.length > LARGEST) return { bytes, headers: {} };
  const vary = { Vary: "Accept-Encoding" };
  if (!acceptsGzip(requested["accept-encoding"])) return { bytes, headers: vary };
  const compressed = gzipSync(bytes, { level: constants.Z_BEST_SPEED });
  return { bytes: compressed, headers: { ...vary, "Content-Encoding": "gzip" } };
}

/** Whether `gzip` is listed and not switched off with `q=0`. */
export function acceptsGzip(accepted: string | string[] | undefined): boolean {
  return String(accepted ?? "")
    .split(",")
    .map((one) => one.trim().toLowerCase().split(/\s*;\s*/))
    .some(([name, weight]) => name === "gzip" && !/^q=0(\.0*)?$/.test(weight ?? ""));
}
