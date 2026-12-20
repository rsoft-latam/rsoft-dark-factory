// A second, deliberately naive implementation of the rules of §1, §9, §10 and §11, with the
// ecosystems, slots, yanks and freezes of stage 2 and the requirements of stage 3. It recomputes everything on each step, so
// that it cannot share a mistake with the service.
import { compare as compareTexts, type Ecosystem } from './versions.ts';

export interface Range { introduced: string | null; fixed: string | null }
/** "heron/libz" */
export type Key = string;
export interface Advisory { advisory_id: string; key: Key; ranges: Range[]; severity: number; exploited_day: number | null }
export interface Requirement { key: Key; range: Range }
export interface Release { version: string; yanked: boolean; requires?: Requirement[] }
export interface Freeze { from: number; until: number }
export interface Deployment { deployment_id: string; criticality: number; windows: number[]; runs: Map<Key, string>; freezes: Freeze[]; last_scan_day?: number | null }
export interface Upgrade { deployment_id: string; ecosystem: string; package: string; version: string }
interface Open { opened_day: number; fix_by: number }

const compared = new Map<string, number>();
/** The order of two versions; worked out once for each pair. */
function compare(ecosystem: Ecosystem, a: string, b: string): number {
  const pair = `${ecosystem} ${a} ${b}`;
  let order = compared.get(pair);
  if (order === undefined) compared.set(pair, (order = compareTexts(ecosystem, a, b)));
  return order;
}

export const ecosystemOf = (key: Key): Ecosystem => key.split('/')[0] as Ecosystem;
export const split = (key: Key): { ecosystem: string; package: string } => ({ ecosystem: key.split('/')[0], package: key.split('/')[1] });

export const inside = (ecosystem: Ecosystem, version: string, ranges: Range[]): boolean =>
  ranges.some((r) => (r.introduced === null || compare(ecosystem, version, r.introduced) >= 0)
    && (r.fixed === null || compare(ecosystem, version, r.fixed) < 0));

/** The release a deployment runs, however the scan wrote its version. */
export function releaseOf(releases: Map<Key, Release[]>, key: Key, version: string): Release {
  return (releases.get(key) as Release[]).find((r) => compare(ecosystemOf(key), r.version, version) === 0) as Release;
}

/** The top-level packages that bring in `key`: found by walking down from each of them. */
export function via(releases: Map<Key, Release[]>, runs: Map<Key, string>, key: Key): string[] {
  const needs = (from: Key): Key[] =>
    (releaseOf(releases, from, runs.get(from) as string).requires ?? []).map((q) => q.key).filter((to) => runs.has(to));
  const needed = new Set([...runs.keys()].flatMap(needs));
  return [...runs.keys()].filter((top) => {
    if (needed.has(top)) return false;
    const seen = new Set([top]);
    for (const at of seen) for (const next of needs(at)) seen.add(next);
    return seen.has(key);
  }).map((top) => top.split('/')[1]).sort();
}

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
          via: via(this.releases, d.runs, a.key),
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

  deployment(id: string) {
    const d = this.deployments.find((x) => x.deployment_id === id) as Deployment;
    return {
      criticality: d.criticality, windows: d.windows, last_scan_day: d.last_scan_day ?? null,
      packages: [...d.runs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, version]) => ({ ...split(key), version })),
    };
  }

  /** This account as it is now, to be looked at later as the end of `day`. */
  copy(): Model {
    return Object.assign(new Model([]), structuredClone({ ...this }));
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
  for (const d of deployments.values()) {
    const moved = new Map(upgrades.filter((u) => u.deployment_id === d.deployment_id).map((u) => [`${u.ecosystem}/${u.package}`, u.version]));
    if (moved.size === 0 || [...moved.keys()].some((key) => !d.runs.has(key))) continue;
    const broken = brokenRequirement(fleet.releases, d.runs, moved);
    if (broken !== null) faults.push(`${d.deployment_id}: ${broken}`);
  }
  if (cost >= slots) return faults;
  const byKey = new Map<Key, Advisory[]>();
  for (const a of fleet.advisories) byKey.set(a.key, [...(byKey.get(a.key) ?? []), a]);
  const links = new Map<Key, Set<Key>>();      // packages that some release connects by a requirement
  for (const [key, all] of fleet.releases) {
    for (const q of all.flatMap((r) => r.requires ?? [])) {
      links.set(key, (links.get(key) ?? new Set()).add(q.key));
      links.set(q.key, (links.get(q.key) ?? new Set()).add(key));
    }
  }
  const groups = new Set(upgrades.map((u) => `${u.ecosystem}/${u.package} ${u.version}`));
  for (const d of deployments.values()) {
    if (reachable(d) !== null) continue;
    const moved = new Map(upgrades.filter((u) => u.deployment_id === d.deployment_id).map((u) => [`${u.ecosystem}/${u.package}`, u.version]));
    const found = closingSet(fleet.releases, links, byKey, d, moved, groups, slots - cost);
    if (found !== null) faults.push(`${cost} of ${slots} slots taken while ${d.deployment_id} could have ${found}`);
  }
  return faults;
}

/** The first requirement of or on an upgraded package that does not hold after the upgrades. */
export function brokenRequirement(releases: Map<Key, Release[]>, runs: Map<Key, string>, moved: Map<Key, string>): string | null {
  const after = new Map([...runs, ...moved]);
  for (const [key, version] of after) {
    for (const q of releaseOf(releases, key, version).requires ?? []) {
      if (!moved.has(key) && !moved.has(q.key)) continue;
      const there = after.get(q.key);
      if (there === undefined || !inside(ecosystemOf(q.key), there, [q.range])) {
        return `${key} ${version} requires ${q.key} from ${q.range.introduced} to ${q.range.fixed}, and it would run ${there}`;
      }
    }
  }
  return null;
}

/** How many combinations the search below may try for one deployment and group of packages. */
export const search = { most: 20_000, skipped: 0 };

/**
 * Rule 4: upgrades of one deployment that could be added and would close an open exposure, or
 * null. It tries every combination of every version. Packages that no requirement connects can
 * be looked at apart from each other: what closes an exposure in one group needs none of the rest.
 */
function closingSet(
  releases: Map<Key, Release[]>, links: Map<Key, Set<Key>>, advisories: Map<Key, Advisory[]>, d: Deployment, moved: Map<Key, string>, groups: Set<string>, free: number,
): string | null {
  const choices = new Map<Key, string[]>();
  for (const [key, runs] of d.runs) {
    if (moved.has(key)) continue;
    choices.set(key, (releases.get(key) ?? []).filter((r) => !r.yanked && compare(ecosystemOf(key), runs, r.version) < 0).map((r) => r.version));
  }
  const closes = (key: Key, version: string): boolean => (advisories.get(key) ?? []).some((a) =>
    inside(ecosystemOf(key), d.runs.get(key) as string, a.ranges) && !inside(ecosystemOf(key), version, a.ranges));
  const left = new Set(choices.keys());
  for (const first of choices.keys()) {
    if (!left.has(first)) continue;
    const group = new Set([first]);
    for (const at of group) for (const other of links.get(at) ?? []) if (d.runs.has(other)) group.add(other);
    const keys = [...group].filter((key) => choices.has(key));
    for (const key of group) left.delete(key);
    if (!keys.some((key) => (choices.get(key) as string[]).some((v) => closes(key, v)))) continue;
    if (keys.reduce((n, key) => n * (1 + (choices.get(key) as string[]).length), 1) > search.most) { search.skipped++; continue; }
    const tryFrom = (index: number, added: Map<Key, string>, cost: number): Map<Key, string> | null => {
      if (cost > free) return null;
      if (index === keys.length) {
        if (![...added].some(([key, v]) => closes(key, v))) return null;
        return brokenRequirement(releases, d.runs, new Map([...moved, ...added])) === null ? added : null;
      }
      const key = keys[index];
      const without = tryFrom(index + 1, added, cost);
      if (without !== null) return without;
      for (const v of choices.get(key) as string[]) {
        const shared = ecosystemOf(key) !== 'plain' && groups.has(`${key} ${v}`);
        const found = tryFrom(index + 1, new Map([...added, [key, v]]), cost + (shared ? 0 : 1));
        if (found !== null) return found;
      }
      return null;
    };
    const found = tryFrom(0, new Map(), 0);
    if (found !== null) return [...found].map(([key, v]) => `${key} to ${v}`).join(' and ');
  }
  return null;
}
