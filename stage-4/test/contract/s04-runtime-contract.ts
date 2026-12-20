import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, advisoryBody, get, invalid, moveTo, ok, post, refused, release, reset, scan, send, summary, world,
} from './client.ts';

export default function (): void {
  beforeEach(() => reset());

  test('health needs no token', async () => {
    ok(await send('GET', '/health', undefined), 200);
  });

  test('a malformed body, a wrong type or an unknown field is 422', async () => {
    await release('libz', '1.0.0');
    const calls: [string, string, Record<string, unknown>][] = [
      ['/releases', TOKENS.feed, { package: 'libz', version: '2.0.0', day: 0 }],
      ['/advisories', TOKENS.feed, advisoryBody('A9')],
      ['/deployments/d1/scans', TOKENS.scanner, { day: 0, packages: [{ package: 'libz', version: '1.0.0' }] }],
      ['/tokens', TOKENS.ops, { team_id: 't1', token: 'tok-new', day: 0 }],
      ['/plans', TOKENS.ops, { day: 0, slots: 1 }],
    ];
    for (const [path, token, body] of calls) {
      for (const raw of ['', '{', 'null', '[]', '"x"', '1', '{"day":0,}', JSON.stringify(body) + 'x']) {
        invalid(await post(path, undefined, { token, raw }), `${path} with ${raw}`);
      }
      invalid(await post(path, undefined, { token }), `${path} without a body`);
      for (const field of Object.keys(body)) {
        const { [field]: _, ...rest } = body;
        invalid(await post(path, rest, { token }), `${path} without ${field}`);
        invalid(await post(path, { ...body, [field]: null }, { token }), `${path} with ${field} null`);
      }
      invalid(await post(path, { ...body, extra: 1 }, { token }), `${path} with an unknown field`);
      const proto = JSON.stringify(body).replace('{', '{"__proto__":{},');
      invalid(await post(path, undefined, { token, raw: proto }), `${path} with a field __proto__`);
    }
    // None of those changed anything: the valid bodies are all accepted now.
    for (const [path, token, body] of calls) {
      const reply = await post(path, body, { token });
      assert.ok(reply.status === 200 || reply.status === 201, `${path}: ${reply.status} ${reply.text}`);
    }
  });

  test('an unknown field inside an object of the body is 422', async () => {
    await release('libz', '1.0.0');
    invalid(await post(
      '/advisories', advisoryBody('A1', { ranges: [{ introduced: null, fixed: null, note: 'x' }] }), { token: TOKENS.feed },
    ));
    invalid(await post(
      '/deployments/d1/scans', { day: 0, packages: [{ package: 'libz', version: '1.0.0', extra: 1 }] }, { token: TOKENS.scanner },
    ));
  });

  test('checks run in order: token, caller, path, body, repeated key, stale time, state', async () => {
    await release('libz', '1.0.0', 5);
    await advise('A1', { day: 5 });
    const badBody = { nonsense: true };

    // token before everything
    refused(await post('/deployments/nope/scans', badBody, { key: null }), 401, 'unauthenticated');
    refused(await post('/plans', badBody, { token: 'who', key: null }), 401, 'unauthenticated');
    // caller before path and body
    refused(await post('/deployments/nope/scans', badBody, { token: TOKENS.t1, key: null }), 403, 'forbidden');
    refused(await post('/advisories/nope/exploited', badBody, { token: TOKENS.ops }), 403, 'forbidden');
    refused(await get('/advisories/nope', TOKENS.feed), 403, 'forbidden');
    refused(await get('/deployments/nope', TOKENS.feed), 403, 'forbidden');
    // path before body, and before the Idempotency-Key
    refused(await post('/deployments/nope/scans', badBody, { token: TOKENS.scanner }), 404, 'not_found');
    refused(await post('/deployments/nope/changes', badBody, { token: TOKENS.ops, key: null }), 404, 'not_found');
    refused(await post('/advisories/nope/exploited', undefined, { token: TOKENS.feed, raw: '{' }), 404, 'not_found');
    // body before a repeated key
    const used = { token: TOKENS.feed, key: 'used' };
    ok(await post('/releases', { package: 'libz', version: '1.1.0', day: 5 }, used), 201);
    invalid(await post('/releases', { package: 'libz', version: '1.1', day: 5 }, used));
    // body before stale time
    invalid(await post('/releases', { package: 'libz', version: '1.1', day: 1 }, { token: TOKENS.feed }));
    // repeated key before stale time
    refused(await post('/releases', { package: 'libz', version: '1.1.0', day: 1 }, used), 409, 'idempotency_key_reuse');
    // stale time before state
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 1 }, { token: TOKENS.feed }), 409, 'stale_time');
    refused(await post('/advisories', advisoryBody('A1', { day: 1 }), { token: TOKENS.feed }), 409, 'stale_time');
    await release('libz', '2.0.0', 20); // a scan may come up to 14 days late
    refused(
      await post('/deployments/d1/scans', { day: 5, packages: [{ package: 'no', version: '1.0.0' }] }, { token: TOKENS.scanner }),
      409, 'stale_time',
    );
    refused(
      await post('/deployments/d1/scans', { day: 6, packages: [{ package: 'no', version: '1.0.0' }] }, { token: TOKENS.scanner }),
      409, 'unknown_release',
    );
    refused(await post('/tokens', { team_id: 't1', token: TOKENS.t2, day: 1 }, { token: TOKENS.ops }), 409, 'stale_time');
  });

  test('reset starts from nothing', async () => {
    await release('libz', '1.0.0', 8);
    await advise('A1', { day: 8 });
    await scan('d1', 8, { libz: '1.0.0' });
    await reset();
    assert.deepEqual(await summary(), { day: 0, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 });
    refused(await get('/advisories/A1'), 404, 'not_found');
    assert.deepEqual(ok(await get('/deployments/d1'), 200).json, {
      deployment: { deployment_id: 'd1', team_id: 't1', criticality: 3, windows: [0, 3], packages: [], last_scan_day: null },
    });
    await release('libz', '1.0.0', 0);
  });

  test('an invalid reset is 422 and changes nothing', async () => {
    await release('libz', '1.0.0', 4);
    const good = world();
    const [t1, t2] = good.teams;
    const [d1] = good.deployments;
    const withDeployment = (more: object): object => ({ ...good, deployments: [{ ...d1, ...more }] });
    const bad: [string, unknown][] = [
      ['not an object', []],
      ['a duplicate team', { ...good, teams: [t1, { ...t2, team_id: 't1' }] }],
      ['a duplicate team token', { ...good, teams: [t1, { ...t2, token: t1.token }] }],
      ['a team token equal to a role token', { ...good, teams: [t1, { ...t2, token: good.ops_token }] }],
      ['two equal role tokens', { ...good, feed_token: good.ops_token }],
      ['an empty token', { ...good, feed_token: '' }],
      ['a token that is not a string', { ...good, scanner_token: 5 }],
      ['an empty team token', { ...good, teams: [t1, { ...t2, token: '' }] }],
      ['an invalid team_id', { ...good, teams: [t1, { ...t2, team_id: 't 2' }], deployments: [d1] }],
      ['a duplicate deployment', { ...good, deployments: [d1, d1] }],
      ['an unlisted team', withDeployment({ team_id: 't9' })],
      ['an invalid deployment_id', withDeployment({ deployment_id: 'd/1' })],
      ['an empty deployment_id', withDeployment({ deployment_id: '' })],
      ...[0, 6, 2.5, '3', null, true].map((v): [string, unknown] => [`criticality ${v}`, withDeployment({ criticality: v })]),
      ...[[], [7], [-1], [1, 1], [1.5], ['1'], null, 3].map(
        (v): [string, unknown] => [`windows ${JSON.stringify(v)}`, withDeployment({ windows: v })],
      ),
      ['an unknown field', { ...good, extra: 1 }],
      ['an unknown field in a team', { ...good, teams: [{ ...t1, extra: 1 }, t2] }],
      ['an unknown field in a deployment', withDeployment({ extra: 1 })],
      ...Object.keys(good).map((field): [string, unknown] => [
        `no ${field}`, Object.fromEntries(Object.entries(good).filter(([name]) => name !== field)),
      ]),
    ];
    for (const [about, body] of bad) invalid(await send('POST', '/_test/reset', body), about);
    invalid(await send('POST', '/_test/reset', undefined, { raw: '{' }), 'malformed JSON');
    assert.equal((await summary()).day, 4);
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 4 }, { token: TOKENS.feed }), 409, 'already_released');
  });

  test('50 requests in flight are all answered, each within its second', async () => {
    await moveTo(0);
    const started = performance.now();
    const replies = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
      const reply = await post('/releases', { package: `p${i % 5}`, version: `1.0.${i}`, day: 0 }, { token: TOKENS.feed });
      return { reply, after: performance.now() - started };
    }));
    for (const { reply, after } of replies) {
      ok(reply, 201);
      assert.ok(after < 1000, `answered after ${after} ms`);
    }
  });
}
