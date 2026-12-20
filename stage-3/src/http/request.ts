/** A request as it arrived, taken apart without judging it. */
import type { IncomingMessage } from "node:http";
import { invalid } from "./fields.ts";

export interface Request {
  readonly method: string;
  /** The decoded parts of the path, or null when the path cannot be decoded. */
  readonly path: readonly string[] | null;
  readonly query: URLSearchParams;
  readonly token: string | null;
  readonly key: string | null;
  readonly body: Buffer;
}

export async function receive(message: IncomingMessage): Promise<Request> {
  const url = message.url ?? "/";
  const mark = url.indexOf("?");
  const bearer = /^bearer +(.+)$/is.exec(headerText(message.headers.authorization) ?? "");
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return {
    method: message.method ?? "GET",
    path: decodePath(mark < 0 ? url : url.slice(0, mark)),
    query: new URLSearchParams(mark < 0 ? "" : url.slice(mark + 1)),
    token: bearer ? bearer[1]! : null,
    key: headerText(message.headers["idempotency-key"]),
    body: Buffer.concat(chunks),
  };
}

/** The JSON value of a body. */
export function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body));
  } catch {
    throw invalid("the body is not JSON");
  }
}

function decodePath(path: string): string[] | null {
  try {
    return path.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return null;
  }
}

/** Node reads header bytes as Latin-1; clients send other characters as UTF-8. */
function headerText(value: string | string[] | undefined): string | null {
  if (value === undefined) return null;
  const text = Array.isArray(value) ? value.join(", ") : value;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "latin1"));
  } catch {
    return text;
  }
}
