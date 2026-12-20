import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOKENS, get, ok, post, refused, reset, send, type DeploymentSeed } from './client.ts';
import { History } from './history.ts';
import { ecosystemOf, planFaults, search, split, type Freeze, type Key, type Range, type Requirement, type Upgrade } from './model.ts';
import { random } from './random.ts';
import { ECOSYSTEMS, compare, rewritten, someVersion } from './versions.ts';

interface Size { deployments: number; days: number; names: string[]; releases: number; everyPair: boolean }
interface AdvisoryRecord {
  advisory_id: string; ecosystem: string; package: string; ranges: Range[]; severity: number; likelihood: number;
  published_day: number; exploited_day: number | null; amended_day: number | null; withdrawn_day: number | null;
}

/** A made-up quarter in which everything happens that the specification names, checked all along. */
async function quarter(seed: number, size: Size): Promise<void> {
  const below = random(seed);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)];
  const windows = (): number[] => {
    const some = [0, 1, 2, 3, 4, 5, 6].filter(() => below(3) === 0);
    return some.length > 0 ? some : [below(7)];
  };
  const seeds: DeploymentSeed[] = Array.from({ length: size.deployments }, (_, i) => ({
    deployment_id: `d${i}`, team_id: pick(['t1', 't2']), criticality: 1 + below(5), windows: windows(),
  }));
  await reset({ deployments: seeds });
  const history = new History(seeds);
  const runs = new Map(seeds.map((s) => [s.deployment_id, new Map<Key, string>()]));   // what truly runs
  const freezes = new Map(seeds.map((s) => [s.deployment_id, [] as Freeze[]]));
  const records = new Map<string, AdvisoryRecord>();
  const ids = seeds.map((s) => s.deployment_id);
  // The same names in several ecosystems: each is a package of its own.
  const keys: Key[] = ECOSYSTEMS.flatMap((e) => size.names.map((name) => `${e}/${name}`));
  const asked = (key: Key): object => (ecosystemOf(key) === 'plain' && below(2) === 0 ? { package: split(key).package } : split(key));
  const version = (key: Key): string => someVersion(ecosystemOf(key), below);
  const released = (key: Key) => history.releases.get(key) ?? [];
  const spelled = (key: Key, v: string): string => (below(3) === 0 ? rewritten(ecosystemOf(key), v, below) : v);
  const asFeed = (path: string, body: object) => post(path, body, { token: TOKENS.feed });

  const someRange = (key: Key): Range => {
    const e = ecosystemOf(key);
    const at = (): string => (released(key).length > 0 && below(2) === 0 ? pick(released(key)).version : version(key));
    const [a, b] = [at(), at()];
    const order = compare(e, a, b);
    const range = order === 0 ? { introduced: a, fixed: null } : order < 0 ? { introduced: a, fixed: b } : { introduced: b, fixed: a };
    return below(3) === 0 ? { ...range, introduced: null } : below(3) === 0 ? { ...range, fixed: null } : range;
  };

  const releaseOne = async (key: Key, day: number): Promise<void> => {
    const next = version(key);
    // Mostly an app requires libraries; now and then a library requires something back.
    const others = keys.filter((k) => k !== key && ecosystemOf(k) === ecosystemOf(key));
    const requires: Requirement[] = others.filter(() => below(10) < (key.endsWith('/app') ? 6 : 1)).map((k) => ({ key: k, range: someRange(k) }));
    const asRequired = requires.map((q) => ({ package: split(q.key).package, range: q.range }));
    const known = released(key).some((r) => compare(ecosystemOf(key), r.version, next) === 0);
    const reply = await asFeed('/releases', { ...asked(key), version: next, day, ...(requires.length > 0 || below(2) === 0 ? { requires: asRequired } : {}) });
    assert.equal(reply.status, known ? 409 : 201, `${key} ${next}: ${reply.text}`);
    if (known) return;
    assert.deepEqual(reply.json, { release: { ...split(key), version: next, day, requires: asRequired } });
    history.releases.set(key, [...released(key), { version: next, yanked: false, requires }]);
    history.accept({ kind: 'other', day });
  };
  const scanOne = async (id: string, day: number, what: Map<Key, string>): Promise<void> => {
    // In any order: nothing may depend on how a scan lists what runs.
    const packages = [...what].map(([key, v]) => ({ ...asked(key), version: v })).sort(() => below(3) - 1);
    const reply = await post(`/deployments/${id}/scans`, { day, packages }, { token: TOKENS.scanner });
    if (day < history.highest - 14) return refused(reply, 409, 'stale_time', `a scan of day ${day} on day ${history.highest}`);
    history.accept({ kind: 'scan', day, deployment_id: id, runs: new Map(what) });
    const { team_id } = seeds.find((s) => s.deployment_id === id) as DeploymentSeed;
    assert.deepEqual(ok(reply, 200).json, { deployment: { deployment_id: id, team_id, ...history.view().deployment(id) } });
  };
  const somethingRuns = (): Map<Key, string> =>
    new Map(keys.filter(() => below(3) > 0).map((key) => [key, spelled(key, pick(released(key)).version)]));

  const advise = async (day: number): Promise<void> => {
    const key = pick(keys);
    const record: AdvisoryRecord = {
      advisory_id: `A${records.size}`, ...(split(key) as { ecosystem: string; package: string }), ranges: Array.from({ length: 1 + below(2) }, () => someRange(key)),
      severity: pick([below(101), 39, 40, 69, 70, 89, 90]), likelihood: below(1001), published_day: day, exploited_day: null, amended_day: null, withdrawn_day: null,
    };
    const { advisory_id, ranges, severity, likelihood } = record;
    const reply = ok(await asFeed('/advisories', { advisory_id, ...asked(key), ranges, severity, likelihood, day }), 201);
    records.set(advisory_id, record);
    assert.deepEqual(reply.json, { advisory: record });
    history.accept({ kind: 'advisory', day, advisory_id, key, ranges, severity });
  };
  const revise = async (day: number): Promise<void> => {
    const record = pick([...records.values()]);
    const { advisory_id } = record;
    const path = `/advisories/${advisory_id}`;
    const kind = below(7);
    if (kind < 3) {
      const parts = 1 + below(3);
      const ranges = parts & 1 ? Array.from({ length: 1 + below(2) }, () => someRange(`${record.ecosystem}/${record.package}`)) : undefined;
      const severity = parts & 2 ? pick([below(101), 39, 40, 89, 90]) : undefined;
      const reply = await asFeed(`${path}/amendments`, { day, ranges, severity });
      if (record.withdrawn_day !== null) return refused(reply, 409, 'withdrawn');
      Object.assign(record, { ranges: ranges ?? record.ranges, severity: severity ?? record.severity, amended_day: day });
      assert.deepEqual(ok(reply, 200).json, { advisory: record });
      history.accept({ kind: 'amendment', day, advisory_id, ranges, severity });
    } else if (kind === 3) {
      const reply = await asFeed(`${path}/withdrawal`, { day });
      if (record.withdrawn_day !== null) return refused(reply, 409, 'withdrawn');
      record.withdrawn_day = day;
      assert.deepEqual(ok(reply, 200).json, { advisory: record });
      history.accept({ kind: 'withdrawal', day, advisory_id });
    } else {
      const since = below(3) === 0 ? undefined : Math.max(0, day - below(12));
      const reply = await asFeed(`${path}/exploited`, { day, since });
      if (record.withdrawn_day !== null) return refused(reply, 409, 'withdrawn');
      if (record.exploited_day !== null) return refused(reply, 409, 'already_exploited');
      if (since !== undefined && since < record.published_day) return refused(reply, 409, 'before_publication');
      record.exploited_day = since ?? day;
      assert.deepEqual(ok(reply, 200).json, { advisory: record });
      history.accept({ kind: 'flag', day, advisory_id, exploited_day: since ?? day });
    }
  };
  const acceptOne = async (day: number): Promise<void> => {
    const open = [...history.view(Math.max(day, history.highest)).open.keys()];
    const any = `${pick(ids)}/${pick([...records.keys(), 'unknown'])}`;
    const pair = open.length > 0 && below(4) > 0 ? pick(open) : any;
    const [deployment_id, advisory_id] = pair.split('/');
    const until = day + below(9);
    const reply = await post('/acceptances', { deployment_id, advisory_id, until, day }, { token: TOKENS.ops });
    if (!open.includes(pair)) return refused(reply, 409, 'not_exposed', pair);
    assert.deepEqual(ok(reply, 201).json, { acceptance: { deployment_id, advisory_id, from: day, until } });
    history.accept({ kind: 'acceptance', day, deployment_id, advisory_id, until });
  };

  const same = async (about: string, asOf?: number, known?: number): Promise<void> => {
    const view = history.view(asOf, known ?? null);
    const query = [asOf === undefined ? '' : `as_of=${asOf}`, known === undefined ? '' : `known=${known}`].filter((q) => q !== '').join('&');
    const when = `${about}${query === '' ? '' : `, ${query}`}`;
    assert.deepEqual((await get(`/exposures?limit=500&${query}`)).json.exposures, view.list(), when);
    assert.deepEqual((await get(`/summary?${query}`)).json, view.summary(), when);
    if (below(4) === 0) {
      const e = pick(ECOSYSTEMS);
      assert.deepEqual((await get(`/exposures?limit=500&ecosystem=${e}&${query}`)).json.exposures, view.list(e), `${when}, ${e}`);
    }
    if (known === undefined) {
      const id = pick(ids);
      const { deployment } = (await get(`/deployments/${id}?${query}`)).json;
      assert.deepEqual(deployment, { deployment_id: id, team_id: deployment.team_id, ...view.deployment(id) }, `${when}, ${id}`);
    }
  };
  const anyPair = (): [number, number] => {
    const asOf = below(history.highest + 1);
    return [asOf, asOf + below(history.highest - asOf + 1)];
  };

  for (const key of keys) for (let i = 0; i < size.releases; i++) await releaseOne(key, 0);
  for (const id of ids) {
    runs.set(id, somethingRuns());
    if (below(6) > 0) await scanOne(id, 0, runs.get(id) as Map<Key, string>);
  }

  // Some days pass without a request: they have a past too.
  for (const day of Array.from({ length: size.days }, (_, i) => i).filter((i) => i === 0 || below(8) > 0)) {
    const about = `seed ${seed}, day ${day}`;
    if (below(2) === 0) await releaseOne(pick(keys), day);
    if (records.size < 3 || below(2) === 0) await advise(day);
    if (below(2) === 0) await revise(day);
    if (below(4) === 0) {
      const key = pick(keys);
      const release = pick(released(key));
      const reply = await asFeed('/yanks', { ...asked(key), version: spelled(key, release.version), day });
      assert.equal(reply.status, release.yanked ? 409 : 200, reply.text);
      if (!release.yanked) history.accept({ kind: 'other', day });
      release.yanked = true;
    }
    if (below(4) === 0) {
      const id = pick(ids);
      const from = day + below(4);
      const freeze = { from, until: from + below(5) };
      ok(await post('/freezes', { deployment_id: id, ...freeze, day }, { token: TOKENS.ops }), 201);
      freezes.get(id)?.push(freeze);
      history.accept({ kind: 'other', day });
    }
    if (below(5) === 0) {
      const change = { deployment_id: pick(ids), criticality: below(3) > 0 ? 1 + below(5) : undefined, windows: windows() };
      const { deployment_id, ...values } = change;
      ok(await post(`/deployments/${deployment_id}/changes`, { day, ...values }, { token: TOKENS.ops }), 200);
      history.accept({ kind: 'change', day, ...change });
    }
    if (below(2) === 0) await acceptOne(day);
    if (history.highest < day) { // the day needs a request before a late scan can be late
      ok(await asFeed('/releases', { package: 'calendar', version: `0.0.${day}`, day }), 201);
      history.accept({ kind: 'other', day });
    }
    for (let i = below(3); i > 0; i--) await scanOne(pick(ids), Math.max(0, day - pick([0, 1, 2, 5, 9, 13, 14, 15, 16])), somethingRuns());
    await same(`${about}, before the plan`);

    const slots = below(6);
    const upgrades: Upgrade[] = ok(await post('/plans', { day, slots }, { token: TOKENS.ops }), 201).json.plan.upgrades;
    history.accept({ kind: 'other', day });
    const now = history.view();
    const fleet = {
      releases: history.releases,
      deployments: [...now.deployments.values()].map((d) => ({ ...d, freezes: freezes.get(d.deployment_id) as Freeze[] })),
      advisories: [...now.advisories].map(([advisory_id, { key, ranges }]) => ({ advisory_id, key, ranges })),
    };
    const faults = planFaults(fleet, day, slots, upgrades, (d, a) => now.acceptedUntil(d, a) !== null);
    assert.deepEqual(faults, [], `${about}: plan of ${slots} slots ${JSON.stringify(upgrades)}`);

    // The teams carry out most of the plan, some reports come late, and now and then a team
    // deploys something of its own.
    const touched = new Set<string>();
    for (const u of upgrades) {
      if (below(4) === 0) continue;
      const key = `${u.ecosystem}/${u.package}`;
      runs.get(u.deployment_id)?.set(key, spelled(key, u.version));
      touched.add(u.deployment_id);
    }
    if (below(3) === 0) {
      const id = pick(ids);
      const key = pick(keys);
      if (below(4) === 0) runs.get(id)?.delete(key);
      else runs.get(id)?.set(key, spelled(key, pick(released(key)).version)); // also a yanked one
      touched.add(id);
    }
    for (const id of touched) if (below(5) > 0) await scanOne(id, day, runs.get(id) as Map<Key, string>);
    await same(`${about}, after the scans`);
    await same(about, ...anyPair());
    await same(about, below(day + 1));
    const record = pick([...records.values()]);
    assert.deepEqual((await get(`/advisories/${record.advisory_id}`)).json, { advisory: record }, about);
  }

  const last = history.highest;
  const pairs = Array.from({ length: last + 1 }, (_, asOf) => Array.from({ length: last - asOf + 1 }, (_, i) => [asOf, asOf + i])).flat();
  for (let day = 0; day <= last; day++) await same(`seed ${seed}, at the end`, day);
  for (const [asOf, known] of pairs) if (size.everyPair || below(pairs.length) < 60) await same(`seed ${seed}, at the end`, asOf, known);
  assert.equal((await get(`/summary?as_of=${last + 1}`)).status, 422);
  assert.equal((await get(`/summary?as_of=${last}&known=${last + 1}`)).status, 422);

  // A service that takes this state over shows the same, and plans as this one does (§13).
  const text = ok(await send('GET', '/_test/export', undefined), 200).text;
  const next = async (): Promise<string[]> => {
    const plans: string[] = [];
    for (let day = last + 1; day <= last + 14; day++) plans.push((await post('/plans', { day, slots: 1 + (day % 4) }, { token: TOKENS.ops })).text);
    return plans;
  };
  const here = await next();
  ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
  for (let i = 0; i < 25; i++) await same(`seed ${seed}, imported`, ...anyPair());
  for (let i = 0; i < 3; i++) await scanOne(pick(ids), last - 14 + i < 0 ? last : last - 14 + i, somethingRuns()); // a late scan still finds its place
  for (let i = 0; i < 10; i++) await same(`seed ${seed}, imported, after late scans`, ...anyPair());
  ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
  const there = await next();
  // Plans asked for one at a time come from the full planner, and only they are the same on both
  // sides. The quick planner may use a ranking made up to 25 changes ago, which a copy does not
  // have: its plans keep the rules and may still differ. QUICK_PLANS=1 says that the service under
  // test was made to use it for every plan, which no setting of the service does.
  if (process.env.QUICK_PLANS !== '1') assert.deepEqual(there, here, `seed ${seed}: the plans after an export and import`);
  assert.equal(search.skipped, 0, 'combinations were skipped');
}

export default function (): void {
  const large: Size = { deployments: 14, days: 60, names: ['app', 'libz', 'liby'], releases: 5, everyPair: false };
  const small: Size = { deployments: 4, days: 20, names: ['app', 'libz'], releases: 4, everyPair: true };
  for (const seed of [1, 2, 3, 4, 5, 6]) test(`seed ${seed}: a quarter of 60 days agrees with the list of accepted requests`, () => quarter(seed, large));
  for (const seed of [11, 12, 13, 14, 15, 16]) test(`seed ${seed}: 20 days, read as of every day and as known on every day after it`, () => quarter(seed, small));
}
