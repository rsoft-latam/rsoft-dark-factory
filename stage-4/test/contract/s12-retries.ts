import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, advisoryBody, exposures, get, invalid, moveTo, ok, post, refused, release, reset, scan, scanBody, send, summary,
  type Reply,
} from './client.ts';

const same = (again: Reply, first: Reply, about = ''): void => {
  assert.equal(again.status, first.status, `${about}: ${again.text}`);
  assert.deepEqual(again.json, first.json, about);
};

export default function (): void {
  beforeEach(() => reset());

  const calls = (): [string, string, Record<string, unknown>][] => [
    ['/releases', TOKENS.feed, { package: 'libz', version: '2.0.0', day: 1 }],
    ['/advisories', TOKENS.feed, advisoryBody('A2', { day: 2 })],
    ['/advisories/A2/exploited', TOKENS.feed, { day: 3 }],
    ['/deployments/d1/scans', TOKENS.scanner, scanBody(4, { libz: '1.0.0' })],
    ['/deployments/d1/changes', TOKENS.ops, { day: 5, criticality: 5 }],
    ['/tokens', TOKENS.ops, { team_id: 't1', token: 'tok-t1-b', day: 6 }],
    ['/plans', TOKENS.ops, { day: 7, slots: 3 }],
  ];

  test('every changing request needs a key of 1 to 200 characters', async () => {
    await release('libz', '1.0.0');
    for (const [path, token, body] of calls()) {
      if (path.endsWith('/exploited')) await advise('A2', { day: 0 });
      for (const key of [null, '', 'k'.repeat(201)]) {
        invalid(await post(path, { ...body, day: 0 }, { token, key }), `${path} with ${key === null ? 'no key' : `a key of ${key.length}`}`);
      }
    }
    assert.equal((await summary()).day, 0);
    ok(await post('/plans', { day: 0, slots: 0 }, { token: TOKENS.ops, key: 'k'.repeat(200) }), 201);
    ok(await post('/plans', { day: 1, slots: 0 }, { token: TOKENS.ops, key: 'k' }), 201);
  });

  test('a repeat returns the first response and changes nothing', async () => {
    await release('libz', '1.0.0');
    const firsts: [string, string, Record<string, unknown>, Reply][] = [];
    for (const [i, [path, token, body]] of calls().entries()) {
      const first = await post(path, body, { token, key: `r${i}` });
      assert.ok(first.status === 200 || first.status === 201, `${path}: ${first.text}`);
      firsts.push([path, token, body, first]);
      same(await post(path, body, { token, key: `r${i}` }), first, path);
    }
    // Later, when all of them are stale and most would be refused, they are still repeats.
    await scan('d1', 20, {});
    const before = [await summary(), (await get('/deployments/d1')).json];
    for (const [i, [path, token, body, first]] of firsts.entries()) {
      same(await post(path, body, { token, key: `r${i}` }), first, `${path}, later`);
    }
    assert.deepEqual([await summary(), (await get('/deployments/d1')).json], before);
  });

  test('a refusal is repeated too, also when the request would succeed now', async () => {
    const early = { token: TOKENS.scanner, key: 'early' };
    const first = await post('/deployments/d1/scans', scanBody(1, { libz: '1.0.0' }), early);
    refused(first, 409, 'unknown_release');
    await release('libz', '1.0.0', 1);
    same(await post('/deployments/d1/scans', scanBody(1, { libz: '1.0.0' }), early), first);
    ok(await post('/deployments/d1/scans', scanBody(1, { libz: '1.0.0' }), { token: TOKENS.scanner }), 200);

    const twice = { token: TOKENS.feed, key: 'twice' };
    const body = { package: 'libz', version: '1.0.0', day: 5 };
    const refusal = await post('/releases', body, twice);
    refused(refusal, 409, 'already_released');
    same(await post('/releases', body, twice), refusal);

    await moveTo(3);
    const late = { token: TOKENS.feed, key: 'late' };
    const stale = await post('/releases', { package: 'libz', version: '3.0.0', day: 2 }, late);
    refused(stale, 409, 'stale_time');
    same(await post('/releases', { package: 'libz', version: '3.0.0', day: 2 }, late), stale);
    refused(await post('/releases', { package: 'libz', version: '3.0.0', day: 3 }, late), 409, 'idempotency_key_reuse');
    assert.equal((await summary()).day, 3);
  });

  test('a request refused before the key is looked at does not use it up', async () => {
    const options = { token: TOKENS.feed, key: 'fresh' };
    invalid(await post('/releases', { package: 'libz', version: 'x', day: 0 }, options));
    refused(await post('/advisories/A1/exploited', { day: 0 }, options), 404, 'not_found');
    ok(await post('/releases', { package: 'libz', version: '1.0.0', day: 0 }, options), 201);
  });

  test('the same key with another body or on another path is a reuse', async () => {
    const options = { token: TOKENS.feed, key: 'one' };
    const body = { package: 'libz', version: '1.0.0', day: 1 };
    const first = ok(await post('/releases', body, options), 201);
    refused(await post('/releases', { ...body, version: '2.0.0' }, options), 409, 'idempotency_key_reuse');
    refused(await post('/releases', { ...body, day: 2 }, options), 409, 'idempotency_key_reuse');
    refused(await post('/advisories', advisoryBody('A1', { day: 1 }), options), 409, 'idempotency_key_reuse');
    refused(await get('/advisories/A1'), 404, 'not_found');
    same(await post('/releases', body, options), first); // a reuse does not replace the first response

    await advise('A1', { day: 1 });
    await advise('A2', { day: 1 });
    const flag = { token: TOKENS.feed, key: 'flag' };
    ok(await post('/advisories/A1/exploited', { day: 1 }, flag), 200);
    refused(await post('/advisories/A2/exploited', { day: 1 }, flag), 409, 'idempotency_key_reuse'); // the same body
    assert.equal((await get('/advisories/A2')).json.advisory.exploited_day, null);
  });

  test('the same JSON written another way is the same body', async () => {
    const options = { token: TOKENS.feed, key: 'json' };
    const first = ok(await post('/releases', { package: 'libz', version: '1.0.0', day: 1 }, options), 201);
    const raw = '{ "day" : 1,\n "version": "1.0.0", "package": "\\u006cibz" }';
    same(await post('/releases', undefined, { ...options, raw }), first);
  });

  test('keys belong to the caller, not to its token', async () => {
    ok(await post('/releases', { package: 'libz', version: '1.0.0', day: 0 }, { token: TOKENS.feed, key: 'shared' }), 201);
    ok(await post('/deployments/d1/scans', scanBody(0, {}), { token: TOKENS.scanner, key: 'shared' }), 200);
    ok(await post('/plans', { day: 0, slots: 0 }, { token: TOKENS.ops, key: 'shared' }), 201);

    ok(await post('/tokens', { role: 'feed', token: 'tok-feed-b', day: 0 }, { token: TOKENS.ops }), 200);
    const again = { token: 'tok-feed-b', key: 'shared' };
    ok(await post('/releases', { package: 'libz', version: '1.0.0', day: 0 }, again), 201);
    refused(await post('/releases', { package: 'libz', version: '1.1.0', day: 0 }, again), 409, 'idempotency_key_reuse');
    refused(
      await post('/releases', { package: 'libz', version: '1.0.0', day: 0 }, { token: TOKENS.feed, key: 'shared' }),
      401, 'unauthenticated',
    );
  });

  test('repeats in flight together have one effect and one answer', async () => {
    await release('libz', '1.0.0');
    await advise('A1');
    const bodies: [string, string, unknown][] = [
      ['/releases', TOKENS.feed, { package: 'libz', version: '2.0.0', day: 1 }],
      ['/deployments/d2/scans', TOKENS.scanner, scanBody(1, { libz: '1.0.0' })],
      ['/plans', TOKENS.ops, { day: 1, slots: 5 }],
    ];
    for (const [path, token, body] of bodies) {
      const replies = await Promise.all(Array.from({ length: 25 }, () => post(path, body, { token, key: 'race' })));
      assert.ok(replies[0].status === 200 || replies[0].status === 201, `${path}: ${replies[0].text}`);
      for (const reply of replies) same(reply, replies[0], path);
    }
    assert.equal((await exposures()).length, 1);
  });

  test('a reset forgets the keys', async () => {
    const options = { token: TOKENS.feed, key: 'k1' };
    ok(await post('/releases', { package: 'libz', version: '1.0.0', day: 0 }, options), 201);
    await reset();
    ok(await post('/releases', { package: 'other', version: '1.0.0', day: 0 }, options), 201);
  });

  test('a read and the test endpoints need no key', async () => {
    for (const path of ['/summary', '/exposures', '/deployments/d1']) ok(await get(path), 200);
    ok(await send('GET', '/_test/export', undefined), 200);
  });
}
