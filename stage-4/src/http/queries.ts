/** The optional query parameters of the reads. */
import type { Fleet } from "../domain/fleet.ts";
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
    day: readDay(query, fleet),
  };
}

/** The day to show: `as_of`, or the highest accepted day without it. */
export function readDay(query: URLSearchParams, fleet: Fleet): number {
  const text = query.get("as_of");
  if (text === null) return fleet.day;
  const { firstDay } = fleet.history;
  const value = /^[0-9]+$/.test(text) ? Number(text) : -1;
  if (value < firstDay || value > fleet.day) {
    throw invalid(`as_of must be a day from ${firstDay} to ${fleet.day}`);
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
