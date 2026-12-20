/** What callers can read about exposures and the fleet's risk. */
import { weightOn } from "./exposures.ts";
import type { Fleet } from "./fleet.ts";
import type { Exposure } from "./model.ts";
import { compareText, lowerBound } from "./order.ts";

export interface ExposurePage {
  /** The deployments to list, in id order. */
  readonly deploymentIds: readonly string[];
  readonly after: { readonly deployment_id: string; readonly advisory_id: string } | null;
  readonly limit: number;
}

/** One page of the open exposures, in deployment order and then advisory order. */
export function listExposures(fleet: Fleet, page: ExposurePage) {
  const { deploymentIds, after, limit } = page;
  const found: Exposure[] = [];
  const start = after ? lowerBound(deploymentIds, after.deployment_id, compareText) : 0;
  for (let i = start; i < deploymentIds.length && found.length <= limit; i++) {
    const open = fleet.exposures.of(deploymentIds[i]!);
    const from =
      after && deploymentIds[i] === after.deployment_id
        ? open.findIndex((one) => compareText(one.advisory_id, after.advisory_id) > 0)
        : 0;
    if (from >= 0) found.push(...open.slice(from, from + limit + 1 - found.length));
  }
  return {
    exposures: found.slice(0, limit).map((one) => exposureView(fleet, one)),
    has_more: found.length > limit,
  };
}

function exposureView(fleet: Fleet, exposure: Exposure) {
  return {
    ...exposure,
    exploited: fleet.advisories.get(exposure.advisory_id)!.exploited_day !== null,
    overdue: fleet.day > exposure.fix_by,
  };
}

/** The fleet as of the highest accepted day (section 11). */
export function summarize(fleet: Fleet) {
  const { day } = fleet;
  const summary = { day, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 };
  for (const deployment of fleet.deployments.values()) {
    for (const exposure of fleet.exposures.of(deployment.deployment_id)) {
      const advisory = fleet.advisories.get(exposure.advisory_id)!;
      summary.open_exposures += 1;
      if (day > exposure.fix_by) summary.overdue += 1;
      if (advisory.exploited_day !== null) summary.exploited_open += 1;
      summary.risk += weightOn(day, exposure, advisory, deployment.criticality);
    }
  }
  return summary;
}
