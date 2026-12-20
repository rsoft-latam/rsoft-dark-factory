import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advisoryBody, change, get, invalid, ok, plan, post, refused, reset, summary, type Reply } from './client.ts';
import { slotsTaken } from './model.ts';

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const feed = { token: TOKENS.feed };
const ops = { token: TOKENS.ops };
const release = async (ecosystem: string, version: string, name = 'libz'): Promise<Reply> =>
  ok(await post('/releases', { ecosystem, package: name, version, day: 0 }, feed), 201);
const advise = async (id: string, ecosystem: string, fixed: string | null, name = 'libz', severity = 75): Promise<Reply> =>
  ok(await post('/advisories', advisoryBody(id, { ecosystem, package: name, severity, ranges: [{ introduced: null, fixed }] }), feed), 201);
const scan = async (id: string, day: number, packages: [string, string, string][]): Promise<Reply> =>
  ok(await post(`/deployments/${id}/scans`, { day, packages: packages.map(([ecosystem, name, version]) => ({ ecosystem, package: name, version })) }, { token: TOKENS.scanner }), 200);
const yank = (ecosystem: string | undefined, version: string, day: number, options = feed): Promise<Reply> =>
  post('/yanks', { ...(ecosystem ? { ecosystem } : {}), package: 'libz', version, day }, options);
const freeze = (id: string, from: number, until: number, day: number, token: string = TOKENS.ops): Promise<Reply> =>
  post('/freezes', { deployment_id: id, from, until, day }, { token });

export default function (): void {
  beforeEach(() => reset({
    deployments: ['d1', 'd2', 'd3', 'd4'].map((deployment_id, i) => ({ deployment_id, team_id: i < 2 ? 't1' : 't2', criticality: 1, windows: EVERY_DAY })),
  }));

  for (const ecosystem of ['heron', 'wren', 'crane']) {
    test(`${ecosystem}: upgrades of one package to one version share a slot`, async () => {
      for (const version of ['1.0.0', '2.0.0']) { await release(ecosystem, version); await release(ecosystem, version, 'liby'); }
      await advise('A1', ecosystem, '2.0.0');
      await advise('A2', ecosystem, '2.0.0', 'liby');
      for (const id of ['d1', 'd2', 'd3', 'd4']) await scan(id, 0, [[ecosystem, 'libz', '1.0.0'], [ecosystem, 'liby', '1.0.0']]);
      assert.deepEqual(await plan(0, 0), []);
      const two = await plan(1, 2);
      assert.equal(two.length, 8); // rule 4: a second slot closes four more
      assert.equal(slotsTaken(two), 2);
      const one = await plan(2, 1);
      assert.equal(slotsTaken(one), 1);
    });
  }

  test('each upgrade of a plain package takes a slot', async () => {
    for (const version of ['1.0.0', '2.0.0']) await release('plain', version);
    await advise('A1', 'plain', '2.0.0');
    for (const id of ['d1', 'd2', 'd3', 'd4']) await scan(id, 0, [['plain', 'libz', '1.0.0']]);
    assert.equal((await plan(0, 3)).length, 3);
    assert.equal((await plan(1, 9)).length, 4);
  });

  test('an upgrade names the release as it was released', async () => {
    await release('heron', '1.0');
    await release('heron', '2.0');
    await advise('A1', 'heron', '2.0.0.0');
    await scan('d1', 0, [['heron', 'libz', '0!1.0.0']]);
    assert.deepEqual(await plan(0, 1), [{ deployment_id: 'd1', ecosystem: 'heron', package: 'libz', version: '2.0' }]);
  });

  test('a yank names the release, once', async () => {
    await release('heron', '2.0');
    refused(await yank('heron', '2.1', 1), 409, 'unknown_release');
    refused(await yank('crane', '2.0', 1), 409, 'unknown_release');
    refused(await yank(undefined, '2.0.0', 1), 409, 'unknown_release');
    assert.deepEqual(ok(await yank('heron', '2.0.0', 9), 200).json, { yank: { ecosystem: 'heron', package: 'libz', version: '2.0', day: 9 } });
    assert.equal((await summary()).day, 9);
    refused(await yank('heron', '2.0', 9), 409, 'already_yanked');
    refused(await yank('heron', '0!2', 10), 409, 'already_yanked');
    refused(await yank('heron', '2.0', 8), 409, 'stale_time');
    refused(await post('/releases', { ecosystem: 'heron', package: 'libz', version: '2.0', day: 9 }, feed), 409, 'already_released');
    const body = { ecosystem: 'heron', package: 'libz', version: '2.0', day: 9 };
    for (const token of [TOKENS.ops, TOKENS.scanner, TOKENS.t1]) refused(await post('/yanks', body, { token }), 403, 'forbidden');
    refused(await post('/yanks', body, { token: null }), 401, 'unauthenticated');
    invalid(await post('/yanks', body, { ...feed, key: null }), 'no key');
    for (const bad of [{ ...body, extra: 1 }, { ...body, version: 'x' }, { ...body, package: 'A' }, { ...body, day: -1 }, { package: 'libz', day: 9 }]) {
      invalid(await post('/yanks', bad, feed), JSON.stringify(bad));
    }
  });

  test('no plan upgrades to a yanked release, and a scan may still report it', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await release('plain', version);
    await advise('A1', 'plain', '1.1.0');
    await scan('d1', 0, [['plain', 'libz', '1.0.0']]);
    ok(await yank(undefined, '1.1.0', 1), 200);
    assert.deepEqual((await plan(1, 5)).map((u) => u.version), ['1.2.0']);
    ok(await yank(undefined, '1.2.0', 2), 200);
    assert.deepEqual(await plan(2, 5), []); // a yanked release closes nothing
    const { deployment } = (await scan('d1', 3, [['plain', 'libz', '1.1.0']])).json;
    assert.equal(deployment.packages[0].version, '1.1.0');
    assert.equal((await summary()).open_exposures, 0);
  });

  test('a freeze, and who may ask for it', async () => {
    const reply = ok(await freeze('d1', 12, 15, 10), 201);
    assert.deepEqual(reply.json, { freeze: { deployment_id: 'd1', from: 12, until: 15, day: 10 } });
    assert.equal((await summary()).day, 10);
    ok(await freeze('d1', 10, 10, 10, TOKENS.t1), 201); // of the team itself, for one day, from today
    ok(await freeze('d1', 12, 15, 10, TOKENS.t1), 201); // freezes may overlap
    refused(await freeze('d3', 12, 15, 10, TOKENS.t1), 404, 'not_found');
    refused(await freeze('nope', 12, 15, 10, TOKENS.t1), 404, 'not_found');
    refused(await freeze('nope', 12, 15, 10), 404, 'not_found');
    for (const token of [TOKENS.feed, TOKENS.scanner]) refused(await freeze('d1', 12, 15, 10, token), 403, 'forbidden');
    refused(await freeze('d1', 12, 15, 9), 409, 'stale_time');
    const body = { deployment_id: 'd1', from: 12, until: 15, day: 10 };
    invalid(await post('/freezes', body, { ...ops, key: null }), 'no key');
    for (const bad of [
      { ...body, from: 9 }, { ...body, until: 11 }, { ...body, from: '12' }, { ...body, until: null }, { ...body, from: 12.5 }, { ...body, extra: 1 },
      { ...body, deployment_id: 5 }, { deployment_id: 'd1', from: 12, day: 10 }, { deployment_id: 'd1', until: 15, day: 10 }, { from: 12, until: 15, day: 10 },
    ]) invalid(await post('/freezes', bad, ops), JSON.stringify(bad));
  });

  test('a frozen deployment has no upgrade, from the first to the last day', async () => {
    for (const version of ['1.0.0', '2.0.0']) await release('plain', version);
    await advise('A1', 'plain', '2.0.0');
    await scan('d1', 0, [['plain', 'libz', '1.0.0']]);
    ok(await freeze('d1', 3, 5, 1), 201);
    ok(await freeze('d1', 5, 6, 1), 201);
    ok(await freeze('d1', 8, 8, 1), 201);
    const planned: number[] = [];
    for (let day = 1; day <= 10; day++) if ((await plan(day, 5)).length > 0) planned.push(day);
    assert.deepEqual(planned, [1, 2, 7, 9, 10]);
    await change('d1', { day: 10, windows: [4] });
    assert.equal((await plan(11, 5)).length, 1); // 11 mod 7 is 4
  });

  test('yanks and freezes are repeated from their key, also for a team', async () => {
    await release('heron', '2.0');
    const pull = { ...feed, key: 'pull' };
    const first = ok(await yank('heron', '2', 1, pull), 200);
    const hold = { token: TOKENS.t1, key: 'hold' };
    const body = { deployment_id: 'd1', from: 2, until: 3, day: 2 };
    const frozen = ok(await post('/freezes', body, hold), 201);
    const unknown = { ...hold, key: 'unknown' };
    const foreign = await post('/freezes', { ...body, deployment_id: 'd3' }, unknown);
    refused(foreign, 404, 'not_found');
    ok(await post('/tokens', { team_id: 't1', token: 'tok-t1-b', day: 5 }, ops), 200);
    assert.deepEqual((await yank('heron', '2', 1, pull)).json, first.json);
    refused(await yank('heron', '2.0', 1, pull), 409, 'idempotency_key_reuse');
    const again = await post('/freezes', body, { ...hold, token: 'tok-t1-b' });
    assert.deepEqual([again.status, again.json], [201, frozen.json]);
    const still = await post('/freezes', { ...body, deployment_id: 'd3' }, { ...unknown, token: 'tok-t1-b' });
    assert.deepEqual([still.status, still.json], [404, foreign.json]);
    ok(await post('/freezes', { ...body, deployment_id: 'd3', day: 5, from: 5, until: 5 }, { token: TOKENS.t2, key: 'hold' }), 201); // another caller's key
    assert.equal((await summary()).day, 5);
    ok(await get('/summary'), 200);
  });
}
