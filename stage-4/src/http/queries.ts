/** The optional query parameters of the reads. */
import type { Fleet } from "../domain/fleet.ts";
import { ALL } from "../domain/moments.ts";
import type { View } from "../domain/past.ts";
import type { ExposurePage } from "../domain/queries.ts";
import { ecosystem, invalid, isId } from "./fields.ts";

const DEFAULT_LIMIT = 100;
const LARGEST_LIMIT = 500;

export function readExposureQuery(
  query: URLSearchParams,
  fleet: Fleet,
): Omit<ExposurePage, "deploymentIds"> {
  const within = query.get("ecosystem");
  return {
    limit: limit(query.get("limit")),
    after: after(query.get("after")),
    ecosystem: within === null ? null : ecosystem(within),
    view: readView(query, fleet),
  };
}

/** The day to show: `as_of`, or the highest accepted day without it. */
export function readDay(query: URLSearchParams, fleet: Fleet): number {
  const text = query.get("as_of");
  return text === null ? fleet.day : dayBetween(text, "as_of", fleet.history.firstDay, fleet.day);
}

/** The day to show and what was known of it: at the end of the day `known`, or by now. */
export function readView(query: URLSearchParams, fleet: Fleet): View {
  const day = readDay(query, fleet);
  const text = query.get("known");
  if (text === null) return { day, cut: ALL };
  if (!query.has("as_of")) throw invalid("known needs as_of");
  const known = dayBetween(text, "known", Math.max(day, fleet.history.knownFrom), fleet.day);
  return { day, cut: fleet.history.cutAfter(known) };
}

function dayBetween(text: string, name: string, first: number, last: number): number {
  const value = /^[0-9]+$/.test(text) ? Number(text) : -1;
  if (value < first || value > last) {
    throw invalid(`${name} must be a day from ${first} to ${last}`);
  }
  return value;
}

function limit(text: string | null): number {
  if (text === null) return DEFAULT_LIMIT;
  const value = /^[0-9]+$/.test(text) ? Number(text) : 0;
  if (value < 1 || value > LARGEST_LIMIT) {
    throw invalid(`limit must be an integer from 1 to ${LARGEST_LIMIT}`);
  }
  return value;
}

function after(text: string | null): ExposurePage["after"] {
  if (text === null) return null;
  const [deployment_id, advisory_id, ...rest] = text.split("/");
  if (!isId(deployment_id) || !isId(advisory_id) || rest.length > 0) {
    throw invalid("after must be <deployment_id>/<advisory_id>");
  }
  return { deployment_id, advisory_id };
}
