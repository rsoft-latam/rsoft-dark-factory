/** Which deployments are exposed to which advisories: rule 2 and section 9. */
import { inRanges } from "../version.ts";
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
  readonly #byDeployment = new Map<string, Map<string, Exposure>>();
  /** Each deployment's exposures in advisory order, until they change. */
  readonly #ordered = new Map<string, readonly Exposure[]>();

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
    this.#ordered.delete(exposure.deployment_id);
  }

  /** Opens, keeps or closes the exposure of a deployment that runs `version` of the package. */
  judge(deployment: Deployment, advisory: Advisory, version: string | undefined, day: number) {
    const open = this.#open(deployment.deployment_id);
    const known = open.get(advisory.advisory_id);
    const holds = version !== undefined && inRanges(version, advisory.ranges);
    if (!holds) {
      if (!open.delete(advisory.advisory_id)) return;
    } else if (known) {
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
    this.#ordered.delete(deployment.deployment_id);
  }

  #open(deploymentId: string): Map<string, Exposure> {
    let open = this.#byDeployment.get(deploymentId);
    if (!open) this.#byDeployment.set(deploymentId, (open = new Map()));
    return open;
  }
}
