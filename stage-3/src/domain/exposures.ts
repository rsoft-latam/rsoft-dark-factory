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

/** Told of every exposure that opens or closes. A new version alone is neither. */
export interface ExposureWatcher {
  opened(exposure: Exposure): void;
  closed(exposure: Exposure): void;
}

/** The open exposures of every deployment. */
export class ExposureBook {
  /** In deployment order, and each list in advisory order. */
  readonly #byDeployment: ReadonlyMap<string, Exposure[]>;
  /** All of them in one list, until any changes. */
  #all: readonly Exposure[] | null = null;

  readonly #watcher: ExposureWatcher;

  /** For the deployments with these ids, given in order. */
  constructor(deploymentIds: readonly string[], watcher: ExposureWatcher) {
    this.#watcher = watcher;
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
    this.#watcher.opened(exposure);
  }

  /** Closes the exposure, if it is open. */
  close(deployment: Deployment, advisory: Advisory): void {
    const { open, place, known } = this.#find(deployment, advisory);
    if (!known) return;
    open.splice(place, 1);
    this.#all = null;
    this.#watcher.closed(known);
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
    if (!known) this.#watcher.opened(exposure);
  }

  /** The open exposure of a deployment to an advisory. */
  find(deployment: Deployment, advisory: Advisory): Exposure | undefined {
    return this.#find(deployment, advisory).known;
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
