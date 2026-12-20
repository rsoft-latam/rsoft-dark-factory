/** Which deployments are exposed to which advisories: rule 2 and section 9. */
import type { Advisory, Deployment, Exposure } from "./model.ts";
import { compareText, lowerBound } from "./order.ts";

/** The day by which an exposure that opens on `openedDay` must be fixed. */
export function fixByDay(openedDay: number, severity: number): number {
  if (severity >= 90) return openedDay + 7;
  if (severity >= 70) return openedDay + 30;
  if (severity >= 40) return openedDay + 90;
  return openedDay + 180;
}

/** An open exposure's weight on a day (section 11). */
export function weightOn(
  day: number,
  exposure: Exposure,
  advisory: Advisory,
  criticality: number,
): number {
  const exploited = advisory.exploited_day !== null && advisory.exploited_day <= day;
  return criticality * advisory.severity * (exploited ? 10 : 1) * (day > exposure.fix_by ? 5 : 1);
}

/** The open exposures of every deployment. */
export class ExposureBook {
  /** In deployment order, and each list in advisory order. */
  readonly #byDeployment: ReadonlyMap<string, Exposure[]>;
  /** All of them in one list, until any changes. */
  #all: readonly Exposure[] | null = null;

  /** For the deployments with these ids, given in order. */
  constructor(deploymentIds: readonly string[]) {
    this.#byDeployment = new Map(deploymentIds.map((id) => [id, []]));
  }

  /** The open exposures of a deployment, in advisory order. */
  of(deploymentId: string): readonly Exposure[] {
    return this.#byDeployment.get(deploymentId)!;
  }

  /** Every open exposure, in deployment order and then advisory order. Never changes later. */
  all(): readonly Exposure[] {
    this.#all ??= ([] as Exposure[]).concat(...this.#byDeployment.values());
    return this.#all;
  }

  /** Puts back an exposure that was open when the state was saved. */
  restore(exposure: Exposure): void {
    this.#byDeployment.get(exposure.deployment_id)!.push(exposure);
    this.#all = null;
  }

  /** Closes the exposure, if it is open. */
  close(deployment: Deployment, advisory: Advisory): void {
    const { open, place, known } = this.#find(deployment, advisory);
    if (!known) return;
    open.splice(place, 1);
    this.#all = null;
  }

  /** The exposure holds, at this version: opens it, or keeps it open from the day it opened. */
  hold(deployment: Deployment, advisory: Advisory, version: string, day: number): void {
    const { open, place, known } = this.#find(deployment, advisory);
    if (known?.version === version) return;
    const exposure: Exposure = known
      ? { ...known, version }
      : {
          deployment_id: deployment.deployment_id,
          advisory_id: advisory.advisory_id,
          package: advisory.package,
          version,
          opened_day: day,
          fix_by: fixByDay(day, advisory.severity),
        };
    open.splice(place, known ? 1 : 0, exposure);
    this.#all = null;
  }

  /** The deployment's list, the exposure's place in it, and the exposure if it is open. */
  #find(deployment: Deployment, advisory: Advisory) {
    const open = this.#byDeployment.get(deployment.deployment_id)!;
    const id = advisory.advisory_id;
    const place = lowerBound(open, id, (one, wanted) => compareText(one.advisory_id, wanted));
    const known = open[place]?.advisory_id === id ? open[place] : undefined;
    return { open, place, known };
  }
}
