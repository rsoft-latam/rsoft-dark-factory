// Plans in flight together with the requests that change what they must respect.
//
// Every request has a day of its own. A request is accepted only when its day is not below the
// highest accepted one, so the accepted requests were carried out in the order of their days,
// whatever order they arrived in. The days are 15 apart, because a scan may be 14 days late. Replaying them in that order gives the state each plan was
// answered for.
import assert from 'node:assert/strict';
import { TOKENS, get, ok, post, send, type DeploymentSeed, type Reply } from './client.ts';
import { ecosystemOf, inside, planFaults, split, type Deployment, type Key, type Range, type Release } from './model.ts';
import { random } from './random.ts';
import { ECOSYSTEMS } from './versions.ts';

export interface Size { deployments: number; packages: number; advisories: number; releases: number; requests: number; inFlight: number }

interface Advisory { advisory_id: string; key: Key; ranges: Range[]; severity: number; exploited_day: null }
interface Acceptance { deployment_id: string; advisory_id: string; from: number; until: number }
interface Fleet {
  acceptances: Acceptance[];
  deployments: Map<string, Deployment>;
  releases: Map<Key, Release[]>;
  advisories: Map<Key, Advisory[]>;
}
interface Step { path: string; token: string; body: Record<string, unknown>; apply: (fleet: Fleet) => void; slots?: number; mayBe?: string[] }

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

const APART = 15;

export class Burst {
  readonly size: Size;
  readonly below: (n: number) => number;
  readonly keys: Key[];
  fleet: Fleet = { acceptances: [], deployments: new Map(), releases: new Map(), advisories: new Map() };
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
    this.keys = Array.from({ length: size.packages }, (_, i) => `${ECOSYSTEMS[i % 4]}/p${i}`);
    this.#tag = `${process.pid}-${seed}-${performance.now()}`;
  }

  #pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)];
  }

  #windows(): number[] {
    const kind = this.below(3);
    return kind === 0 ? [0, 1, 2, 3, 4, 5, 6] : kind === 1 ? [this.below(7)] : [0, 1, 2, 3, 4, 5, 6].filter((d) => d % 3 === this.below(3) || d === 2);
  }

  #runs(): Map<Key, string> {
    return new Map(this.keys.filter(() => this.below(8) > 0).map((name) => [name, `1.${this.below(4)}.0`]));
  }

  #advisory(isNew = true): Advisory {
    const fixed = this.below(8) === 0 ? null : `1.${1 + this.below(this.size.releases + 1)}.0`;
    return {
      advisory_id: isNew ? `A${this.next.advisory++}` : '', key: this.#pick(this.keys), severity: this.below(101), exploited_day: null,
      ranges: [{ introduced: null, fixed }],
    };
  }

  /** Every second package of an ecosystem requires the one before it, at versions near its own. */
  #release(key: Key, minor: number): Release {
    const index = this.keys.indexOf(key);
    const below = index >= 4 && index % 8 >= 4 ? this.keys[index - 4] : null;
    const range = { introduced: minor < 3 ? null : `1.${minor - 3}.0`, fixed: minor % 3 === 0 ? null : `1.${minor + 3}.0` };
    return { version: `1.${minor}.0`, yanked: false, requires: below === null ? [] : [{ key: below, range }] };
  }

  #releaseBody(day: number, key: Key, { version, requires }: Release): Record<string, unknown> {
    return { ...split(key), version, day, requires: (requires ?? []).map((q) => ({ package: split(q.key).package, range: q.range })) };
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
      acceptances: [],
      deployments: new Map(deployments.map((d) => [d.deployment_id, { ...d, runs: new Map(), freezes: [] }])),
      releases: new Map(this.keys.map((key) => [key, Array.from({ length: this.size.releases }, (_, i) => this.#release(key, i))])),
      advisories: new Map(this.keys.map((key) => [key, []])),
    };
    const key = (): string => `${this.#tag}-setup-${this.below(2 ** 30)}-${this.below(2 ** 30)}`;
    await together([...this.fleet.releases].flatMap(([key, all]) => all.map((one) => this.#releaseBody(0, key, one))), 16,
      async (body) => void ok(await post('/releases', body, { token: TOKENS.feed, key: key() }), 201));
    await together(Array.from({ length: this.size.advisories }, () => this.#advisory()), 16, async (advisory) => {
      ok(await post('/advisories', this.#advisoryBody(0, advisory), { token: TOKENS.feed, key: key() }), 201);
      this.fleet.advisories.get(advisory.key)?.push(advisory);
    });
    await together([...this.fleet.deployments], 16, async ([id, d]) => {
      d.runs = this.#runs();
      ok(await post(`/deployments/${id}/scans`, this.#scanBody(0, d.runs), { token: TOKENS.scanner, key: key() }), 200);
    });
  }

  #advisoryBody(day: number, { advisory_id, key, ranges, severity }: Advisory): Record<string, unknown> {
    return { advisory_id, ...split(key), ranges, severity, likelihood: 10, day };
  }

  #scanBody(day: number, runs: Map<Key, string>): Record<string, unknown> {
    return { day, packages: [...runs].map(([key, version]) => ({ ...split(key), version })) };
  }

  #step(day: number): Step {
    const roll = this.below(27);
    if (roll < 11) {
      const slots = this.#pick([0, 2, 5, 40, 300, 1000]);
      return { path: '/plans', token: TOKENS.ops, body: { day, slots }, apply: () => {}, slots };
    }
    const id = `d${this.below(this.size.deployments)}`;
    if (roll < 16) {
      // a scan replaces everything: packages go, come back, move up and move down
      const runs = this.below(6) === 0 ? new Map<Key, string>() : this.#runs();
      for (const key of runs.keys()) if (this.below(4) === 0) runs.set(key, `1.${this.below(this.size.releases)}.0`);
      return {
        path: `/deployments/${id}/scans`, token: TOKENS.scanner, body: this.#scanBody(day, runs),
        apply: (fleet) => { (fleet.deployments.get(id) as Deployment).runs = runs; },
      };
    }
    if (roll < 18) {
      const windows = this.#windows();
      return {
        path: `/deployments/${id}/changes`, token: TOKENS.ops, body: { day, windows, criticality: 1 + this.below(5) },
        apply: (fleet) => { (fleet.deployments.get(id) as Deployment).windows = windows; },
      };
    }
    if (roll >= 23) {
      // Any advisory: one that is withdrawn or does not touch the deployment is refused.
      const advisory_id = `A${this.below(this.next.advisory)}`;
      const path = `/advisories/${advisory_id}`;
      const revise = (fleet: Fleet, change: (a: Advisory) => Advisory | null): void => {
        for (const [key, all] of fleet.advisories) fleet.advisories.set(key, all.flatMap((a) => (a.advisory_id === advisory_id ? change(a) ?? [] : [a])));
      };
      if (roll === 23) {
        const { ranges, severity } = this.#advisory(false);
        return { path: `${path}/amendments`, token: TOKENS.feed, body: { day, ranges, severity }, mayBe: ['withdrawn', 'not_found'], apply: (fleet) => revise(fleet, (a) => ({ ...a, ranges, severity })) };
      }
      if (roll === 24) return { path: `${path}/withdrawal`, token: TOKENS.feed, body: { day }, mayBe: ['withdrawn', 'not_found'], apply: (fleet) => revise(fleet, () => null) };
      const until = day + APART * this.below(12);
      return {
        path: '/acceptances', token: TOKENS.ops, body: { deployment_id: id, advisory_id, until, day }, mayBe: ['not_exposed'],
        apply: (fleet) => { fleet.acceptances.push({ deployment_id: id, advisory_id, from: day, until }); },
      };
    }
    if (roll === 18) {
      const advisory = this.#advisory();
      return {
        path: '/advisories', token: TOKENS.feed, body: this.#advisoryBody(day, advisory),
        apply: (fleet) => { fleet.advisories.get(advisory.key)?.push(advisory); },
      };
    }
    if (roll < 21) {
      const freeze = { from: day + APART * this.below(4), until: day + APART * (4 + this.below(10)) };
      return {
        path: '/freezes', token: TOKENS.ops, body: { deployment_id: id, ...freeze, day },
        apply: (fleet) => { (fleet.deployments.get(id) as Deployment).freezes.push(freeze); },
      };
    }
    const key = this.#pick(this.keys);
    if (roll === 21) {
      const version = `1.${this.below(this.size.releases)}.0`;
      return {
        path: '/yanks', token: TOKENS.feed, body: { ...split(key), version, day }, mayBe: ['already_yanked'],
        apply: (fleet) => { (fleet.releases.get(key)?.find((r) => r.version === version) as Release).yanked = true; },
      };
    }
    const release = this.#release(key, this.next.minor++);
    return {
      path: '/releases', token: TOKENS.feed, body: this.#releaseBody(day, key, release),
      apply: (fleet) => { fleet.releases.get(key)?.push(release); },
    };
  }

  /** One burst of plans and changes in flight together, then every plan checked. */
  async run(): Promise<void> {
    const steps = Array.from({ length: this.size.requests }, () => this.#step(this.day += APART));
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
      } else if (step.mayBe?.includes(reply.json?.error?.code)) {
        this.counts.changes++;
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

  #check(about: string, day: number, slots: number, upgrades: Parameters<typeof planFaults>[3]): void {
    const { acceptances, deployments, releases, advisories } = this.fleet;
    const fleet = { releases, deployments: [...deployments.values()], advisories: [...advisories.values()].flat() };
    const covered = new Set(acceptances.filter((a) => a.from <= day && day <= a.until).map((a) => `${a.deployment_id}/${a.advisory_id}`));
    const accepted = (d: string, a: string): boolean => covered.has(`${d}/${a}`);
    for (const fault of planFaults(fleet, day, slots, upgrades, accepted)) this.#fault(`${about}: ${fault}`);
    this.counts.checked += upgrades.length;
  }

  /** The service and this account of it still agree on what is exposed. */
  async #compareFleet(): Promise<void> {
    let expected = 0;
    for (const d of this.fleet.deployments.values()) {
      for (const [key, runs] of d.runs) expected += (this.fleet.advisories.get(key) as Advisory[]).filter((a) => inside(ecosystemOf(key), runs, a.ranges)).length;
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
  burst.day = saved.day + 100 * APART;                              // days no earlier burst has used
  await burst.run();
  assert.ok(burst.counts.plans > 0);
  return burst;
}
