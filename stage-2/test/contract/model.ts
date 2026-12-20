// A second, deliberately naive implementation of the rules of §1, §9, §10 and §11, with the
// ecosystems, slots, yanks and freezes of stage 2. It recomputes everything on each step, so
// that it cannot share a mistake with the service.
import { compare, type Ecosystem } from './versions.ts';

export interface Range { introduced: string | null; fixed: string | null }
/** "heron/libz" */
export type Key = string;
export interface Advisory { advisory_id: string; key: Key; ranges: Range[]; severity: number; exploited_day: number | null }
export interface Release { version: string; yanked: boolean }
export interface Freeze { from: number; until: number }
export interface Deployment { deployment_id: string; criticality: number; windows: number[]; runs: Map<Key, string>; freezes: Freeze[] }
export interface Upgrade { deployment_id: string; ecosystem: string; package: string; version: string }
interface Open { opened_day: number; fix_by: number }

export const ecosystemOf = (key: Key): Ecosystem => key.split('/')[0] as Ecosystem;
export const split = (key: Key): { ecosystem: string; package: string } => ({ ecosystem: key.split('/')[0], package: key.split('/')[1] });

export const inside = (ecosystem: Ecosystem, version: string, ranges: Range[]): boolean =>
  ranges.some((r) => (r.introduced === null || compare(ecosystem, version, r.introduced) >= 0)
    && (r.fixed === null || compare(ecosystem, version, r.fixed) < 0));

const daysToFix = (severity: number): number => (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);

export class Model {
  day = 0;
  releases = new Map<Key, Release[]>();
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
    const version = d.runs.get(a.key);
    return version !== undefined && inside(ecosystemOf(a.key), version, a.ranges);
  }

  list(ecosystem?: string) {
    const found = [];
    for (const d of [...this.deployments].sort((x, y) => (x.deployment_id < y.deployment_id ? -1 : 1))) {
      for (const a of [...this.advisories].sort((x, y) => (x.advisory_id < y.advisory_id ? -1 : 1))) {
        const open = this.open.get(`${d.deployment_id}/${a.advisory_id}`);
        if (!open || (ecosystem !== undefined && ecosystemOf(a.key) !== ecosystem)) continue;
        found.push({
          deployment_id: d.deployment_id, advisory_id: a.advisory_id, ...split(a.key), version: d.runs.get(a.key),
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

  faults(day: number, slots: number, upgrades: Upgrade[]): string[] {
    return planFaults(this, day, slots, upgrades);
  }
}

/** One slot for each upgrade of a plain package, one for each other package and version. */
export function slotsTaken(upgrades: Upgrade[]): number {
  return new Set(upgrades.map((u) => `${u.ecosystem}/${u.package} ${u.version}${u.ecosystem === 'plain' ? ` ${u.deployment_id}` : ''}`)).size;
}

interface Fleet { releases: Map<Key, Release[]>; advisories: Iterable<Advisory>; deployments: Iterable<Deployment> }

/** What is wrong with a plan under rules 3 and 4; empty when nothing is. */
export function planFaults(fleet: Fleet, day: number, slots: number, upgrades: Upgrade[]): string[] {
  const faults: string[] = [];
  const deployments = new Map([...fleet.deployments].map((d) => [d.deployment_id, d]));
  const taken = new Set<string>();
  const cost = slotsTaken(upgrades);
  const reachable = (d: Deployment): string | null =>
    (!d.windows.includes(day % 7) ? `outside its windows ${d.windows}` : d.freezes.some((f) => f.from <= day && day <= f.until) ? 'frozen' : null);
  if (cost > slots) faults.push(`${cost} slots taken of ${slots}`);
  for (const u of upgrades) {
    const key = `${u.ecosystem}/${u.package}`;
    const d = deployments.get(u.deployment_id);
    const runs = d?.runs.get(key);
    const about = `${u.deployment_id} ${key} from ${runs} to ${u.version}`;
    if (!d || runs === undefined) { faults.push(`${about}: does not run it`); continue; }
    const why = reachable(d);
    if (why !== null) faults.push(`${about}: ${why}`);
    const release = fleet.releases.get(key)?.find((r) => r.version === u.version);
    if (!release) faults.push(`${about}: no release is written so`);
    else if (release.yanked) faults.push(`${about}: yanked`);
    if (compare(ecosystemOf(key), runs, u.version) >= 0) faults.push(`${about}: not newer`);
    const pair = `${u.deployment_id} ${key}`;
    if (taken.has(pair)) faults.push(`${about}: twice`);
    taken.add(pair);
  }
  if (cost >= slots) return faults;
  const byKey = new Map<Key, Advisory[]>();
  for (const a of fleet.advisories) byKey.set(a.key, [...(byKey.get(a.key) ?? []), a]);
  const closable = new Map<string, string | null>();           // package and running version -> why
  for (const d of deployments.values()) {
    if (reachable(d) !== null) continue;
    for (const [key, runs] of d.runs) {
      if (taken.has(`${d.deployment_id} ${key}`)) continue;
      let why = closable.get(`${key} ${runs}`);
      if (why === undefined) {
        const e = ecosystemOf(key);
        const newer = (fleet.releases.get(key) ?? []).filter((r) => !r.yanked && compare(e, runs, r.version) < 0);
        const found = byKey.get(key)?.find((a) => inside(e, runs, a.ranges) && newer.some((r) => !inside(e, r.version, a.ranges)));
        closable.set(`${key} ${runs}`, (why = found ? found.advisory_id : null));
      }
      if (why !== null) faults.push(`${cost} of ${slots} slots taken while ${d.deployment_id} ${key} ${runs} has a fix for ${why}`);
    }
  }
  return faults;
}
