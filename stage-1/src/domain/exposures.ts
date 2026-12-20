/** Which deployments are exposed to which advisories: rule 2 and section 9. */
import type { Advisory, Deployment, Exposure } from "./model.ts";
import { compareText } from "./order.ts";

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
  readonly #deploymentIds: readonly string[];
  readonly #byDeployment = new Map<string, Map<string, Exposure>>();
  /** Each deployment's exposures in advisory order, until they change. */
  readonly #ordered = new Map<string, readonly Exposure[]>();
  /** All of them in order, until any changes. */
  #all: readonly Exposure[] | null = null;

  /** For the deployments with these ids, given in order. */
  constructor(deploymentIds: readonly string[]) {
    this.#deploymentIds = deploymentIds;
  }

  /** Every open exposure, in deployment order and then advisory order. */
  all(): readonly Exposure[] {
    this.#all ??= this.#deploymentIds.flatMap((id) => this.of(id));
    return this.#all;
  }

  /** The open exposures of a deployment, in advisory order. */
  of(deploymentId: string): readonly Exposure[] {
    let list = this.#ordered.get(deploymentId);
    if (!list) {
      list = [...(this.#byDeployment.get(deploymentId)?.values() ?? [])].sort((a, b) =>
        compareText(a.advisory_id, b.advisory_id),
      );
      this.#ordered.set(deploymentId, list);
    }
    return list;
  }

  /** Puts back an exposure that was open when the state was saved. */
  restore(exposure: Exposure): void {
    this.#open(exposure.deployment_id).set(exposure.advisory_id, exposure);
    this.#changed(exposure.deployment_id);
  }

  /** Closes the exposure, if it is open. */
  close(deployment: Deployment, advisory: Advisory): void {
    if (this.#open(deployment.deployment_id).delete(advisory.advisory_id)) {
      this.#changed(deployment.deployment_id);
    }
  }

  /** The exposure holds, at this version: opens it, or keeps it open from the day it opened. */
  hold(deployment: Deployment, advisory: Advisory, version: string, day: number): void {
    const open = this.#open(deployment.deployment_id);
    const known = open.get(advisory.advisory_id);
    if (known) {
      if (known.version === version) return;
      open.set(advisory.advisory_id, { ...known, version });
    } else {
      open.set(advisory.advisory_id, {
        deployment_id: deployment.deployment_id,
        advisory_id: advisory.advisory_id,
        package: advisory.package,
        version,
        opened_day: day,
        fix_by: fixByDay(day, advisory.severity),
      });
    }
    this.#changed(deployment.deployment_id);
  }

  #changed(deploymentId: string): void {
    this.#ordered.delete(deploymentId);
    this.#all = null;
  }

  #open(deploymentId: string): Map<string, Exposure> {
    let open = this.#byDeployment.get(deploymentId);
    if (!open) this.#byDeployment.set(deploymentId, (open = new Map()));
    return open;
  }
}
