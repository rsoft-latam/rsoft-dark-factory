/** The operations dashboard: one page and the files it loads, all served by the service itself. */
import { readFileSync } from "node:fs";

export interface DashboardFile {
  type: string;
  body: Buffer;
  headers?: Record<string, string>;
}

const COMMON = { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };

/** The page may load from and talk to this service only, and may not send its form anywhere. */
const PAGE = {
  ...COMMON,
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
};

/** From path to file. */
export const dashboard: ReadonlyMap<string, DashboardFile> = new Map([
  ["/dashboard", file("page.html", "text/html; charset=utf-8", PAGE)],
  ["/dashboard/page.css", file("page.css", "text/css; charset=utf-8", COMMON)],
  ["/dashboard/page.js", file("page.js", "text/javascript; charset=utf-8", COMMON)],
  ["/dashboard/icon.svg", file("icon.svg", "image/svg+xml", COMMON)],
]);

function file(name: string, type: string, headers: Record<string, string>): DashboardFile {
  return { type, headers, body: readFileSync(new URL(name, import.meta.url)) };
}
