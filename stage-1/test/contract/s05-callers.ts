import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, advisoryBody, get, invalid, ok, post, refused, release, reset, send, type Reply,
} from './client.ts';

const ops = { token: TOKENS.ops };
const rotate = (body: Record<string, unknown>): Promise<Reply> => post('/tokens', body, ops);

export default function (): void {
  beforeEach(() => reset());

  test('each caller may do exactly what the table says', async () => {
    await release('libz', '1.0.0');
    await advise('A1');
    const calls: [string, string, unknown, string[]][] = [
      ['POST', '/releases', { package: 'libz', version: '2.0.0', day: 0 }, ['feed']],
      ['POST', '/advisories', advisoryBody('A2'), ['feed']],
      ['POST', '/advisories/A1/exploited', { day: 0 }, ['feed']],
      ['POST', '/deployments/d1/scans', { day: 0, packages: [] }, ['scanner']],
      ['POST', '/deployments/d1/changes', { day: 0, criticality: 3 }, ['ops']],
      ['POST', '/plans', { day: 0, slots: 1 }, ['ops']],
      ['GET', '/advisories/A1', undefined, ['ops']],
      ['GET', '/deployments/d1', undefined, ['ops', 't1']],
      ['GET', '/exposures', undefined, ['ops', 't1', 't2']],
      ['GET', '/summary', undefined, ['ops']],
      ['POST', '/tokens', { team_id: 't2', token: 'tok-other', day: 0 }, ['ops']], // last: it takes t2's token away
    ];
    for (const [method, path, body, allowed] of calls) {
      const call = (token: string | null, headers = {}): Promise<Reply> =>
        (method === 'GET' ? send(method, path, undefined, { token, headers }) : post(path, body, { token, headers }));
      const about = `${method} ${path}`;
      refused(await call(null), 401, 'unauthenticated', `${about} without a token`);
      refused(await call('nobody'), 401, 'unauthenticated', `${about} with an unknown token`);
      refused(await call(null, { authorization: TOKENS.ops }), 401, 'unauthenticated', `${about} without Bearer`);
      refused(await call(null, { authorization: 'Bearer ' }), 401, 'unauthenticated', `${about} with an empty token`);
      for (const [caller, token] of Object.entries(TOKENS)) {
        if (allowed.includes(caller)) continue;
        if (path === '/deployments/d1' && caller === 't2') refused(await call(token), 404, 'not_found', `${about} as ${caller}`);
        else refused(await call(token), 403, 'forbidden', `${about} as ${caller}`);
      }
      for (const caller of allowed) {
        const { status, text } = await call(TOKENS[caller as keyof typeof TOKENS]);
        assert.ok(status === 200 || status === 201, `${about} as ${caller}: ${status} ${text}`);
      }
    }
  });

  test("another team's deployment is 404 to a team, like an unknown one", async () => {
    refused(await get('/deployments/d3', TOKENS.t1), 404, 'not_found');
    refused(await get('/deployments/nope', TOKENS.t1), 404, 'not_found');
    refused(await get('/deployments/nope', TOKENS.ops), 404, 'not_found');
    ok(await get('/deployments/d3', TOKENS.t2), 200);
    refused(await post('/deployments/d1/scans', { day: 0, packages: [] }, { token: TOKENS.t1 }), 403, 'forbidden');
  });

  test('a new token replaces the old one', async () => {
    const team = ok(await rotate({ team_id: 't1', token: 'tok-t1-b', day: 12 }), 200);
    assert.deepEqual(team.json, { token: { team_id: 't1', day: 12 } });
    refused(await get('/deployments/d1', TOKENS.t1), 401, 'unauthenticated');
    ok(await get('/deployments/d1', 'tok-t1-b'), 200);
    refused(await get('/deployments/d3', 'tok-t1-b'), 404, 'not_found');

    const feed = ok(await rotate({ role: 'feed', token: 'tok-feed-b', day: 12 }), 200);
    assert.deepEqual(feed.json, { token: { role: 'feed', day: 12 } });
    const body = { package: 'libz', version: '1.0.0', day: 12 };
    refused(await post('/releases', body, { token: TOKENS.feed }), 401, 'unauthenticated');
    ok(await post('/releases', body, { token: 'tok-feed-b' }), 201);

    const scanner = ok(await rotate({ role: 'scanner', token: 'tok-scanner-b', day: 12 }), 200);
    assert.deepEqual(scanner.json, { token: { role: 'scanner', day: 12 } });
    refused(await post('/deployments/d1/scans', { day: 12, packages: [] }, { token: TOKENS.scanner }), 401, 'unauthenticated');
    ok(await post('/deployments/d1/scans', { day: 12, packages: [] }, { token: 'tok-scanner-b' }), 200);
  });

  test('a token that is held or was held is taken', async () => {
    ok(await rotate({ team_id: 't1', token: 'second', day: 0 }), 200);
    ok(await rotate({ team_id: 't1', token: 'third', day: 0 }), 200);
    for (const token of [...Object.values(TOKENS), 'second', 'third']) {
      refused(await rotate({ team_id: 't1', token, day: 0 }), 409, 'token_taken', token);
      refused(await rotate({ role: 'scanner', token, day: 0 }), 409, 'token_taken', token);
    }
    ok(await get('/deployments/d1', 'third'), 200);
    refused(await get('/deployments/d1', 'second'), 401, 'unauthenticated');
    await reset(); // and a reset forgets them
    ok(await rotate({ team_id: 't1', token: 'second', day: 0 }), 200);
  });

  test('the body names exactly one caller', async () => {
    const bad: Record<string, unknown>[] = [
      { token: 'n', day: 0 },
      { role: 'feed', team_id: 't1', token: 'n', day: 0 },
      { role: 'ops', token: 'n', day: 0 },
      { role: 'team', token: 'n', day: 0 },
      { role: 'constructor', token: 'n', day: 0 },
      { role: null, token: 'n', day: 0 },
      { role: null, team_id: 't1', token: 'n', day: 0 },
      { team_id: 5, token: 'n', day: 0 },
      { team_id: 't1', token: '', day: 0 },
      { team_id: 't1', token: 5, day: 0 },
      { team_id: 't1', token: 'n', day: 0, extra: 1 },
    ];
    for (const body of bad) invalid(await rotate(body), JSON.stringify(body));
    refused(await rotate({ team_id: 'nobody', token: 'n', day: 0 }), 404, 'not_found');
    ok(await rotate({ team_id: 't1', token: 'n', day: 0 }), 200);
  });
}
