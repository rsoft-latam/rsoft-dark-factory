// A second, deliberately naive implementation of the rules of §1, §9, §10 and §11.
// It recomputes everything on each step, so that it cannot share a mistake with the service.

export interface Range { introduced: string | null; fixed: string | null }
export interface Advisory { advisory_id: string; package: string; ranges: Range[]; severity: number; exploited_day: number | null }
export interface Deployment { deployment_id: string; criticality: number; windows: number[]; runs: Map<string, string> }
export interface Upgrade { deployment_id: string; package: string; version: string }
interface Open { opened_day: number; fix_by: number }

export function older(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

const inside = (version: string, ranges: Range[]): boolean =>
  ranges.some((r) => (r.introduced === null || !older(version, r.introduced)) && (r.fixed === null || older(version, r.fixed)));

const daysToFix = (severity: number): number => (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

export class Model {
  day = 0;
  releases = new Map<string, string[]>();
  advisories: Advisory[] = [];
  deployments: Deployment[];
  open = new Map<string, Open>();

  constructor(deployments: Deployment[]) {
    this.deployments = deployments;
  }

  /** Call after every accepted request, with its day. */
  settle(day: number): void {
    this.day = day;
    const now = new Map<string, Open>();
    for (const d of this.deployments) {
      for (const a of this.advisories) {
        if (!this.exposed(d, a)) continue;
        const id = `${d.deployment_id}/${a.advisory_id}`;
        now.set(id, this.open.get(id) ?? { opened_day: day, fix_by: day + daysToFix(a.severity) });
      }
    }
    this.open = now;
  }

  exposed(d: Deployment, a: Advisory): boolean {
    const version = d.runs.get(a.package);
    return version !== undefined && inside(version, a.ranges);
  }

  list() {
    const found = [];
    for (const d of [...this.deployments].sort((x, y) => (x.deployment_id < y.deployment_id ? -1 : 1))) {
      for (const a of [...this.advisories].sort((x, y) => (x.advisory_id < y.advisory_id ? -1 : 1))) {
        const open = this.open.get(`${d.deployment_id}/${a.advisory_id}`);
        if (!open) continue;
        found.push({
          deployment_id: d.deployment_id, advisory_id: a.advisory_id, package: a.package, version: d.runs.get(a.package),
          ...open, exploited: a.exploited_day !== null, overdue: this.day > open.fix_by,
        });
      }
    }
    return found;
  }

  summary() {
    const list = this.list();
    const risk = list.reduce((sum, e) => {
      const d = this.deployments.find((x) => x.deployment_id === e.deployment_id) as Deployment;
      const a = this.advisories.find((x) => x.advisory_id === e.advisory_id) as Advisory;
      return sum + d.criticality * a.severity * (e.exploited ? 10 : 1) * (e.overdue ? 5 : 1);
    }, 0);
    return {
      day: this.day, open_exposures: list.length, overdue: list.filter((e) => e.overdue).length,
      exploited_open: list.filter((e) => e.exploited).length, risk,
    };
  }

  /** What is wrong with a plan under rules 3 and 4 of §1; empty when nothing is. */
  faults(day: number, slots: number, upgrades: Upgrade[]): string[] {
    const faults: string[] = [];
    const taken = new Set<string>();
    if (upgrades.length > slots) faults.push(`${upgrades.length} upgrades in ${slots} slots`);
    for (const u of upgrades) {
      const text = JSON.stringify(u);
      const d = this.deployments.find((x) => x.deployment_id === u.deployment_id);
      const runs = d?.runs.get(u.package);
      if (!d || runs === undefined) { faults.push(`does not run it: ${text}`); continue; }
      if (!d.windows.includes(day % 7)) faults.push(`outside its windows: ${text}`);
      if (!this.releases.get(u.package)?.includes(u.version)) faults.push(`not released: ${text}`);
      if (!older(runs, u.version)) faults.push(`not newer than ${runs}: ${text}`);
      const id = `${u.deployment_id}/${u.package}`;
      if (taken.has(id)) faults.push(`twice: ${text}`);
      taken.add(id);
    }
    if (upgrades.length < slots) {
      for (const d of this.deployments.filter((x) => x.windows.includes(day % 7))) {
        for (const a of this.advisories.filter((x) => this.exposed(d, x) && !taken.has(`${d.deployment_id}/${x.package}`))) {
          const runs = d.runs.get(a.package) as string;
          const closing = this.releases.get(a.package)?.find((v) => older(runs, v) && !inside(v, a.ranges));
          if (closing) faults.push(`a slot is free and ${d.deployment_id} ${a.package} ${closing} would close ${a.advisory_id}`);
        }
      }
    }
    return faults;
  }
}
