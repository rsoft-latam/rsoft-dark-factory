// The service's account of the fleet, worked out from nothing but the list of accepted requests.
//
// Every question replays the requests that count for it, moment by moment: in the order of their
// days, and within a day in the order they were accepted. Nothing is kept between two questions.
import { ecosystemOf, inside, split, via, type Key, type Range, type Release } from './model.ts';

export type Event = { day: number } & (
  | { kind: 'advisory'; advisory_id: string; key: Key; ranges: Range[]; severity: number }
  | { kind: 'amendment'; advisory_id: string; ranges?: Range[]; severity?: number }
  | { kind: 'withdrawal'; advisory_id: string }
  | { kind: 'flag'; advisory_id: string; exploited_day: number }
  | { kind: 'scan'; deployment_id: string; runs: Map<Key, string> }
  | { kind: 'change'; deployment_id: string; criticality?: number; windows?: number[] }
  | { kind: 'acceptance'; deployment_id: string; advisory_id: string; until: number }
  | { kind: 'other' });

interface Seed { deployment_id: string; criticality: number; windows: number[] }
interface InForce { key: Key; ranges: Range[]; severity: number }

const daysToFix = (severity: number): number => (severity >= 90 ? 7 : severity >= 70 ? 30 : severity >= 40 ? 90 : 180);
const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class History {
  readonly events: Event[] = [];
  /** What is released now: a release never changes what it requires. */
  readonly releases = new Map<Key, Release[]>();
  readonly seeds: Seed[];
  highest = 0;

  constructor(seeds: Seed[]) {
    this.seeds = seeds;
  }

  accept(event: Event): void {
    this.events.push(event);
    this.highest = Math.max(this.highest, event.day);
  }

  /** The end of day `day`, as known now or, with `known`, as it was known at the end of that day. */
  view(day = this.highest, known: number | null = null): View {
    const cut = known === null ? -1 : this.events.findIndex((e) => e.day > known);
    return new View(this, cut < 0 ? this.events : this.events.slice(0, cut), day);
  }
}

export class View {
  readonly day: number;
  readonly releases: Map<Key, Release[]>;
  readonly deployments = new Map<string, Seed & { runs: Map<Key, string>; last_scan_day: number | null }>();
  /** Advisories that cover something at the end of the day. */
  readonly advisories = new Map<string, InForce>();
  /** Open exposures, "deployment/advisory", with the day they opened. */
  readonly open = new Map<string, number>();
  readonly #exploited = new Set<string>();
  readonly #accepted = new Map<string, number>();

  constructor(history: History, events: Event[], day: number) {
    this.day = day;
    this.releases = history.releases;
    for (const seed of history.seeds) this.deployments.set(seed.deployment_id, { ...seed, runs: new Map(), last_scan_day: null });
    for (const e of events) {
      if (e.kind === 'flag' && e.exploited_day <= day) this.#exploited.add(e.advisory_id);
      if (e.kind === 'acceptance' && e.day <= day && day <= e.until) {
        const pair = `${e.deployment_id}/${e.advisory_id}`;
        this.#accepted.set(pair, Math.max(e.until, this.#accepted.get(pair) ?? 0));
      }
    }
    const moments = events.map((e, order) => ({ e, order })).filter(({ e }) => e.day <= day).sort((a, b) => a.e.day - b.e.day || a.order - b.order);
    for (const { e } of moments) this.#happen(e);
  }

  #happen(e: Event): void {
    if (e.kind === 'advisory') {
      this.advisories.set(e.advisory_id, { key: e.key, ranges: e.ranges, severity: e.severity });
    } else if (e.kind === 'amendment') {
      const advisory = this.advisories.get(e.advisory_id) as InForce;
      this.advisories.set(e.advisory_id, { ...advisory, ranges: e.ranges ?? advisory.ranges, severity: e.severity ?? advisory.severity });
    } else if (e.kind === 'withdrawal') {
      this.advisories.delete(e.advisory_id);
    } else if (e.kind === 'change') {
      const d = this.deployments.get(e.deployment_id) as Seed;
      d.criticality = e.criticality ?? d.criticality;
      d.windows = e.windows ?? d.windows;
      return;
    } else if (e.kind === 'scan') {
      const d = this.deployments.get(e.deployment_id) as { runs: Map<Key, string>; last_scan_day: number | null };
      d.runs = e.runs;
      d.last_scan_day = e.day;
      const known = new Set([...this.advisories.keys(), ...[...this.open.keys()].filter((id) => id.startsWith(`${e.deployment_id}/`)).map((id) => id.split('/')[1])]);
      for (const advisory_id of known) this.#judge(e.deployment_id, advisory_id, e.day);
      return;
    } else {
      return;
    }
    for (const id of this.deployments.keys()) this.#judge(id, e.advisory_id, e.day);
  }

  #judge(deployment_id: string, advisory_id: string, day: number): void {
    const pair = `${deployment_id}/${advisory_id}`;
    const advisory = this.advisories.get(advisory_id);
    const version = advisory && this.deployments.get(deployment_id)?.runs.get(advisory.key);
    if (!advisory || version === undefined || !inside(ecosystemOf(advisory.key), version, advisory.ranges)) this.open.delete(pair);
    else if (!this.open.has(pair)) this.open.set(pair, day);
  }

  acceptedUntil(deployment_id: string, advisory_id: string): number | null {
    return this.#accepted.get(`${deployment_id}/${advisory_id}`) ?? null;
  }

  list(ecosystem?: string) {
    return [...this.open].map(([pair, opened_day]) => {
      const [deployment_id, advisory_id] = pair.split('/');
      const { key, severity } = this.advisories.get(advisory_id) as InForce;
      const { runs } = this.deployments.get(deployment_id) as { runs: Map<Key, string> };
      const fix_by = opened_day + daysToFix(severity);
      const accepted_until = this.acceptedUntil(deployment_id, advisory_id);
      return {
        deployment_id, advisory_id, ...split(key), version: runs.get(key), via: via(this.releases, runs, key), opened_day, fix_by,
        exploited: this.#exploited.has(advisory_id), overdue: accepted_until === null && this.day > fix_by, accepted_until,
      };
    }).filter((e) => ecosystem === undefined || e.ecosystem === ecosystem)
      .sort((a, b) => text(a.deployment_id, b.deployment_id) || text(a.advisory_id, b.advisory_id));
  }

  summary() {
    const list = this.list();
    const weight = (e: (typeof list)[number]): number => (e.accepted_until !== null ? 0
      : (this.deployments.get(e.deployment_id) as Seed).criticality * (this.advisories.get(e.advisory_id) as InForce).severity
        * (e.exploited ? 10 : 1) * (e.overdue ? 5 : 1));
    return {
      day: this.day, open_exposures: list.length, overdue: list.filter((e) => e.overdue).length,
      exploited_open: list.filter((e) => e.exploited).length, risk: list.reduce((sum, e) => sum + weight(e), 0),
    };
  }

  deployment(id: string) {
    const { criticality, windows, runs, last_scan_day } = this.deployments.get(id) as Seed & { runs: Map<Key, string>; last_scan_day: number | null };
    return {
      criticality, windows, last_scan_day,
      packages: [...runs].sort(([a], [b]) => text(a, b)).map(([key, version]) => ({ ...split(key), version })),
    };
  }
}
