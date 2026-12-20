/** The optional query parameters of `GET /exposures`. */
import type { ExposurePage } from "../domain/queries.ts";
import { ecosystem, invalid, isId } from "./fields.ts";

const DEFAULT_LIMIT = 100;
const LARGEST_LIMIT = 500;

export function readExposureQuery(query: URLSearchParams): Omit<ExposurePage, "deploymentIds"> {
  const within = query.get("ecosystem");
  return {
    limit: limit(query.get("limit")),
    after: after(query.get("after")),
    ecosystem: within === null ? null : ecosystem(within),
  };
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
