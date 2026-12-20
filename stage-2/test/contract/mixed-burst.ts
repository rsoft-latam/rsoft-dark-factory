// Plans in flight together with the requests that change what they must respect.
//
// Every request has a day of its own. A request is accepted only when its day is not below the
// highest accepted one, so the accepted requests were carried out in the order of their days,
// whatever order they arrived in. Replaying them in that order gives the state each plan was
// answered for.
import assert from 'node:assert/strict';
import { TOKENS, get, ok, post, send, type DeploymentSeed, type Reply } from './client.ts';
import { older, type Range } from './model.ts';

export interface Size { deployments: number; packages: number; advisories: number; releases: number; requests: number; inFlight: number }

interface Advisory { advisory_id: string; package: string; ranges: Range[]; severity: number }
interface Fleet {
  deployments: Map<string, { windows: number[]; runs: Map<string, string> }>;
  releases: Map<string, string[]>;
  advisories: Map<string, Advisory[]>;            // by package
}
interface Step { path: string; token: string; body: Record<string, unknown>; apply: (fleet: Fleet) => void; slots?: number }

/** Repeatable numbers: a failing seed fails again. */
export function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * below);
  };
}

const inside = (version: string, ranges: Range[]): boolean =>
  ranges.some((r) => (r.introduced === null || !older(version, r.introduced)) && (r.fixed === null || older(version, r.fixed)));

/** Sends all, at most `inFlight` at a time, started in order. */
async function together<T>(items: T[], inFlight: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: inFlight }, async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index], index);
    }
  }));
}

export class Burst {
  readonly size: Size;
  readonly below: (n: number) => number;
  readonly names: string[];
  fleet: Fleet = { deployments: new Map(), releases: new Map(), advisories: new Map() };
  /** The days go on from here. */
  day = 0;
  /** Faults found, at most a few of them. */
  readonly faults: string[] = [];
  readonly counts = { plans: 0, upgrades: 0, changes: 0, stale: 0, checked: 0, slowest: 0 };
  /** Numbers of the next new advisory and release; they belong to the fleet. */
  next = { advisory: 0, minor: 0 };
  readonly #tag: string;

  constructor(size: Size, seed: number) {
    this.size = size;
    this.below = random(seed);
    this.names = Array.from({ length: size.packages }, (_, i) => `p${i}`);
    this.#tag = `${process.pid}-${seed}-${performance.now()}`;
  }

  #pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)];
  }

  #windows(): number[] {
    const kind = this.below(3);
    return kind === 0 ? [0, 1, 2, 3, 4, 5, 6] : kind === 1 ? [this.below(7)] : [0, 1, 2, 3, 4, 5, 6].filter((d) => d % 3 === this.below(3) || d === 2);
  }

  #runs(): Map<string, string> {
    return new Map(this.names.filter(() => this.below(8) > 0).map((name) => [name, `1.${this.below(4)}.0`]));
  }

  #advisory(): Advisory {
    const fixed = this.below(8) === 0 ? null : `1.${1 + this.below(this.size.releases + 1)}.0`;
    return {
      advisory_id: `A${this.next.advisory++}`, package: this.#pick(this.names), severity: this.below(101),
      ranges: [{ introduced: null, fixed }],
    };
  }

  /** The same ids as in every other burst, with another fleet behind them. */
  async reset(): Promise<void> {
    this.day = 0;
    const deployments: DeploymentSeed[] = Array.from({ length: this.size.deployments }, (_, i) => ({
      deployment_id: `d${i}`, team_id: 't1', criticality: 1 + this.below(5), windows: this.#windows(),
    }));
    ok(await send('POST', '/_test/reset', {
      teams: [{ team_id: 't1', token: TOKENS.t1 }], deployments,
      feed_token: TOKENS.feed, scanner_token: TOKENS.scanner, ops_token: TOKENS.ops,
    }), 204);
    this.next = { advisory: 0, minor: this.size.releases };
    this.fleet = {
      deployments: new Map(deployments.map((d) => [d.deployment_id, { windows: d.windows, runs: new Map() }])),
      releases: new Map(this.names.map((name) => [name, Array.from({ length: this.size.releases }, (_, i) => `1.${i}.0`)])),
      advisories: new Map(this.names.map((name) => [name, []])),
    };
    const key = (): string => `${this.#tag}-setup-${this.below(2 ** 30)}-${this.below(2 ** 30)}`;
    await together([...this.fleet.releases].flatMap(([name, all]) => all.map((version) => ({ package: name, version, day: 0 }))), 16,
      async (body) => void ok(await post('/releases', body, { token: TOKENS.feed, key: key() }), 201));
    await together(Array.from({ length: this.size.advisories }, () => this.#advisory()), 16, async (advisory) => {
      ok(await post('/advisories', { ...advisory, likelihood: 10, day: 0 }, { token: TOKENS.feed, key: key() }), 201);
      this.fleet.advisories.get(advisory.package)?.push(advisory);
    });
    await together([...this.fleet.deployments], 16, async ([id, d]) => {
      d.runs = this.#runs();
      ok(await post(`/deployments/${id}/scans`, this.#scanBody(0, d.runs), { token: TOKENS.scanner, key: key() }), 200);
    });
  }

  #scanBody(day: number, runs: Map<string, string>): Record<string, unknown> {
    return { day, packages: [...runs].map(([name, version]) => ({ package: name, version })) };
  }

  #step(day: number): Step {
    const roll = this.below(20);
    if (roll < 11) {
      const slots = this.#pick([0, 5, 40, 300, 1000, 1000]);
      return { path: '/plans', token: TOKENS.ops, body: { day, slots }, apply: () => {}, slots };
    }
    const id = `d${this.below(this.size.deployments)}`;
    if (roll < 16) {
      // a scan replaces everything: packages go, come back, move up and move down
      const runs = this.below(6) === 0 ? new Map<string, string>() : this.#runs();
      for (const name of runs.keys()) if (this.below(4) === 0) runs.set(name, `1.${this.below(this.size.releases)}.0`);
      return {
        path: `/deployments/${id}/scans`, token: TOKENS.scanner, body: this.#scanBody(day, runs),
        apply: (fleet) => { (fleet.deployments.get(id) as { runs: Map<string, string> }).runs = runs; },
      };
    }
    if (roll < 18) {
      const windows = this.#windows();
      return {
        path: `/deployments/${id}/changes`, token: TOKENS.ops, body: { day, windows, criticality: 1 + this.below(5) },
        apply: (fleet) => { (fleet.deployments.get(id) as { windows: number[] }).windows = windows; },
      };
    }
    if (roll === 18) {
      const advisory = this.#advisory();
      return {
        path: '/advisories', token: TOKENS.feed, body: { ...advisory, likelihood: 10, day },
        apply: (fleet) => { fleet.advisories.get(advisory.package)?.push(advisory); },
      };
    }
    const name = this.#pick(this.names);
    const version = `1.${this.next.minor++}.0`;
    return {
      path: '/releases', token: TOKENS.feed, body: { package: name, version, day },
      apply: (fleet) => { fleet.releases.get(name)?.push(version); },
    };
  }

  /** One burst of plans and changes in flight together, then every plan checked. */
  async run(): Promise<void> {
    const steps = Array.from({ length: this.size.requests }, () => this.#step(++this.day));
    const replies: Reply[] = [];
    const key = (index: number): string => `${this.#tag}-${steps[index].body.day}-${index}`;
    await together(steps, this.size.inFlight, async (step, index) => {
      const started = performance.now();
      replies[index] = await post(step.path, step.body, { token: step.token, key: key(index) });
      this.counts.slowest = Math.max(this.counts.slowest, performance.now() - started);
    });
    for (const [index, step] of steps.entries()) {
      const reply = replies[index];
      const about = `day ${step.body.day} ${step.path}`;
      if (reply.status === 409 && reply.json?.error?.code === 'stale_time') {
        this.counts.stale++;
      } else if (reply.status !== 200 && reply.status !== 201) {
        this.#fault(`${about}: ${reply.status} ${reply.text.slice(0, 200)}`);
      } else if (step.slots !== undefined) {
        this.counts.plans++;
        this.counts.upgrades += reply.json.plan.upgrades.length;
        this.#check(about, step.body.day as number, step.slots, reply.json.plan.upgrades);
      } else {
        this.counts.changes++;
        step.apply(this.fleet);
      }
    }
    // Plans and changes repeated now, when all of them are stale, give the first answers again.
    for (let index = 0; index < steps.length; index += Math.ceil(steps.length / 20)) {
      const again = await post(steps[index].path, steps[index].body, { token: steps[index].token, key: key(index) });
      if (again.status !== replies[index].status || again.text !== replies[index].text) this.#fault(`day ${steps[index].body.day}: another answer when repeated`);
    }
    await this.#compareFleet();
  }

  #fault(text: string): void {
    if (this.faults.length < 10) this.faults.push(text);
  }

  #check(about: string, day: number, slots: number, upgrades: { deployment_id: string; package: string; version: string }[]): void {
    const { deployments, releases, advisories } = this.fleet;
    const taken = new Set<string>();
    if (upgrades.length > slots) this.#fault(`${about}: ${upgrades.length} upgrades for ${slots} slots`);
    for (const u of upgrades) {
      const d = deployments.get(u.deployment_id);
      const runs = d?.runs.get(u.package);
      const id = `${u.deployment_id} ${u.package}`;
      const text = `${about}: ${id} from ${runs} to ${u.version}`;
      if (!d || runs === undefined) this.#fault(`${text}: does not run it`);
      else if (!d.windows.includes(day % 7)) this.#fault(`${text}: outside its windows ${d.windows}`);
      else if (!releases.get(u.package)?.includes(u.version)) this.#fault(`${text}: not released`);
      else if (!older(runs, u.version)) this.#fault(`${text}: not newer`);
      if (taken.has(id)) this.#fault(`${text}: twice`);
      taken.add(id);
      this.counts.checked++;
    }
    if (upgrades.length >= slots) return;
    const closable = new Map<string, string | null>();       // package and running version -> why
    for (const [id, d] of deployments) {
      if (!d.windows.includes(day % 7)) continue;
      for (const [name, runs] of d.runs) {
        if (taken.has(`${id} ${name}`)) continue;
        let why = closable.get(`${name} ${runs}`);
        if (why === undefined) {
          const newer = (releases.get(name) as string[]).filter((v) => older(runs, v));
          const found = advisories.get(name)?.find((a) => inside(runs, a.ranges) && newer.some((v) => !inside(v, a.ranges)));
          closable.set(`${name} ${runs}`, (why = found ? found.advisory_id : null));
        }
        if (why !== null) this.#fault(`${about}: ${upgrades.length} of ${slots} slots used while ${id} ${name} ${runs} has a fix for ${why}`);
      }
    }
  }

  /** The service and this account of it still agree on what is exposed. */
  async #compareFleet(): Promise<void> {
    let expected = 0;
    for (const d of this.fleet.deployments.values()) {
      for (const [name, runs] of d.runs) expected += (this.fleet.advisories.get(name) as Advisory[]).filter((a) => inside(runs, a.ranges)).length;
    }
    const { open_exposures } = ok(await get('/summary'), 200).json;
    if (open_exposures !== expected) this.#fault(`${open_exposures} open exposures, expected ${expected}`);
  }
}

/** Bursts on one fleet, on another fleet with the same ids, and on the first one imported again. */
export async function mixedBursts(size: Size, seed: number): Promise<Burst> {
  const burst = new Burst(size, seed);
  await burst.reset();
  await burst.run();
  const saved = { text: ok(await send('GET', '/_test/export', undefined), 200).text, fleet: structuredClone(burst.fleet), next: { ...burst.next }, day: burst.day };
  await burst.reset();
  await burst.run();
  ok(await send('POST', '/_test/import', undefined, { raw: saved.text }), 204);
  burst.fleet = saved.fleet;
  burst.next = saved.next;
  burst.day = saved.day + 1000;                              // days no earlier burst has used
  await burst.run();
  assert.ok(burst.counts.plans > 0);
  return burst;
}
