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

function newExposure(
  { deployment_id }: Deployment,
  { advisory_id, package: key, severity }: Advisory,
  version: string,
  day: number,
): Exposure {
  const fix_by = fixByDay(day, severity);
  return { deployment_id, advisory_id, package: key, version, opened_day: day, fix_by };
}

/** Told of every exposure that opens or closes. A new version alone is neither. */
export interface ExposureWatcher {
  opened(exposure: Exposure): void;
  closed(exposure: Exposure): void;
}

/** The open exposures of every deployment. */
export class ExposureBook {
  /** In deployment order, and each list in advisory order. */
  readonly #byDeployment: Map<string, Exposure[]>;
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

  /** Opens an exposure to an advisory that has just been published. */
  open(deployment: Deployment, advisory: Advisory, version: string, day: number): void {
    const { open, place } = this.#find(deployment, advisory);
    const exposure = newExposure(deployment, advisory, version, day);
    open.splice(place, 0, exposure);
    this.#all = null;
    this.#watcher.opened(exposure);
  }

  /**
   * Goes on from a scan: `keptAt` gives the version at which an open exposure still holds, or
   * undefined when it closes, and `opening` the advisories that hold now and did not before.
   */
  rescan(
    deployment: Deployment,
    keptAt: (exposure: Exposure) => string | undefined,
    opening: readonly { readonly advisory: Advisory; readonly version: string }[],
    day: number,
  ): void {
    const next: Exposure[] = [];
    for (const exposure of this.#byDeployment.get(deployment.deployment_id)!) {
      const version = keptAt(exposure);
      if (version === undefined) this.#watcher.closed(exposure);
      else next.push(version === exposure.version ? exposure : { ...exposure, version });
    }
    for (const { advisory, version } of opening) {
      const exposure = newExposure(deployment, advisory, version, day);
      next.push(exposure);
      this.#watcher.opened(exposure);
    }
    if (opening.length > 0) next.sort((a, b) => compareText(a.advisory_id, b.advisory_id));
    this.#byDeployment.set(deployment.deployment_id, next);
    this.#all = null;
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
