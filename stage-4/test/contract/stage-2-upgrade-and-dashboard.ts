import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { TOKENS, get, invalid, ok, plan, post, refused, reset, send, summary } from './client.ts';

/** A document of the stage-1 service, with requests it had answered and what it showed. */
const before = JSON.parse(readFileSync(new URL('stage-1-export.json', import.meta.url), 'utf8')) as {
  requests: { path: string; caller: keyof typeof TOKENS; key: string; body: unknown; status: number; answer: unknown }[];
  shown: { summary: object; exposures: object[]; deployments: { packages: object[] }[]; advisories: object[] };
  document: Record<string, unknown>;
};
const load = (document: unknown) => send('POST', '/_test/import', document);
const plain = (row: object): object => ({ ecosystem: 'plain', ...row });

export default function (): void {
  beforeEach(() => reset());

  test('a document of the stage-1 service goes on here', async () => {
    ok(await load(before.document), 204);
    assert.deepEqual(await summary(), before.shown.summary);
    assert.deepEqual((await get('/exposures')).json.exposures, before.shown.exposures.map((e) => ({ ...plain(e), via: [(e as { package: string }).package], accepted_until: null })));
    assert.deepEqual((await get('/exposures?ecosystem=heron')).json.exposures, []);
    for (const [i, id] of ['d1', 'd2', 'd3'].entries()) {
      const { deployment } = ok(await get(`/deployments/${id}`), 200).json;
      assert.deepEqual(deployment, { ...before.shown.deployments[i], packages: before.shown.deployments[i].packages.map(plain) });
    }
    for (const [i, id] of ['A1', 'A2'].entries()) assert.deepEqual((await get(`/advisories/${id}`)).json.advisory, { ...plain(before.shown.advisories[i]), amended_day: null, withdrawn_day: null });
    // the quarter continues
    refused(await post('/plans', { day: 5, slots: 1 }, { token: TOKENS.ops }), 409, 'already_planned');
    refused(await post('/releases', { ecosystem: 'plain', package: 'libz', version: '1.2.0', day: 5 }, { token: TOKENS.feed }), 409, 'already_released');
    refused(await get('/deployments/d1', TOKENS.t1), 401, 'unauthenticated'); // its token was replaced
    ok(await get('/deployments/d1', 'tok-t1-b'), 200);
    refused(await post('/tokens', { role: 'feed', token: TOKENS.t1, day: 5 }, { token: TOKENS.ops }), 409, 'token_taken');
    ok(await post('/releases', { ecosystem: 'wren', package: 'libz', version: '1.2.0', day: 6 }, { token: TOKENS.feed }), 201);
    assert.deepEqual((await plan(9, 5)).map((u) => [u.deployment_id, u.ecosystem, u.package, u.version]), [['d1', 'plain', 'libz', '1.2.0'], ['d3', 'plain', 'libz', '1.2.0']]);
  });

  test('answers of the stage-1 service are repeated exactly as they were', async () => {
    ok(await load(before.document), 204);
    const shown = await summary();
    for (const { path, caller, key, body, status, answer } of before.requests) {
      const again = await post(path, body, { token: TOKENS[caller], key });
      assert.deepEqual([again.status, again.json], [status, answer], `${path} ${key}`);
    }
    assert.deepEqual(await summary(), shown);
    const [first] = before.requests;
    const other = { ...(first.body as object), ecosystem: 'plain' };
    refused(await post(first.path, other, { token: TOKENS.feed, key: first.key }), 409, 'idempotency_key_reuse');
    // and once more after a transfer between two services of this stage
    const text = ok(await send('GET', '/_test/export', undefined), 200).text;
    await reset();
    ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
    for (const { path, caller, key, body, status, answer } of before.requests) {
      const again = await post(path, body, { token: TOKENS[caller], key });
      assert.deepEqual([again.status, again.json], [status, answer], `${path} ${key}, imported twice`);
    }
  });

  test('an edited document of the stage-1 service is 422', async () => {
    ok(await post('/releases', { package: 'mine', version: '1.0.0', day: 0 }, { token: TOKENS.feed }), 201);
    const text = JSON.stringify(before.document);
    for (const [from, to] of [['1.1.0', '1.1.1'], ['d1', 'd9'], ['libz', 'libx'], ['{', '{"extra":1,'], ['exposure-state/1', 'exposure-state/2']]) {
      assert.ok(text.includes(from), from);
      invalid(await send('POST', '/_test/import', undefined, { raw: text.replace(from, to) }), `${from} made ${to}`);
    }
    for (const field of Object.keys(before.document)) {
      const { [field]: _, ...rest } = before.document;
      invalid(await load(rest), `without ${field}`);
    }
    refused(await post('/releases', { package: 'mine', version: '1.0.0', day: 0 }, { token: TOKENS.feed }), 409, 'already_released');
  });

  test('a transfer keeps ecosystems, yanks and freezes', async () => {
    const feed = { token: TOKENS.feed };
    for (const version of ['1.0', '2.0', '3.0']) ok(await post('/releases', { ecosystem: 'heron', package: 'libz', version, day: 0 }, feed), 201);
    ok(await post('/advisories', { advisory_id: 'A1', ecosystem: 'heron', package: 'libz', ranges: [{ introduced: null, fixed: '2' }], severity: 80, likelihood: 5, day: 0 }, feed), 201);
    for (const id of ['d1', 'd2', 'd3']) ok(await post(`/deployments/${id}/scans`, { day: 0, packages: [{ ecosystem: 'heron', package: 'libz', version: '0!1.0.0' }] }, { token: TOKENS.scanner }), 200);
    ok(await post('/yanks', { ecosystem: 'heron', package: 'libz', version: '2.0', day: 1 }, { ...feed, key: 'pull' }), 200);
    ok(await post('/freezes', { deployment_id: 'd2', from: 3, until: 4, day: 1 }, { token: TOKENS.t1, key: 'hold' }), 201);
    const look = async () => [await summary(), (await get('/exposures')).json, (await get('/deployments/d1')).json];
    const shown = await look();
    const text = ok(await send('GET', '/_test/export', undefined), 200).text;
    const go = async () => [await plan(3, 5), await plan(5, 5)];
    const planned = await go();
    await reset();
    ok(await send('POST', '/_test/import', undefined, { raw: text }), 204);
    assert.deepEqual(await look(), shown);
    refused(await post('/yanks', { ecosystem: 'heron', package: 'libz', version: '2', day: 1 }, feed), 409, 'already_yanked');
    ok(await post('/yanks', { ecosystem: 'heron', package: 'libz', version: '2.0', day: 1 }, { ...feed, key: 'pull' }), 200);
    assert.deepEqual(await go(), planned);
    assert.deepEqual(planned[0].map((u) => [u.deployment_id, u.version]).sort(), [['d1', '3.0'], ['d3', '3.0']]); // day 3: d2 is frozen
  });

  test('the dashboard is served without a token and loads nothing from elsewhere', async () => {
    const page = ok(await send('GET', '/dashboard', undefined), 200);
    assert.match(String(page.headers['content-type']), /^text\/html/);
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'/);
    const files = [...page.text.matchAll(/(?:src|href)="([^"]+)"/g)].map((found) => found[1]);
    assert.ok(files.length >= 2);
    for (const file of files) {
      assert.match(file, /^\/dashboard\//);
      const loaded = ok(await send('GET', file, undefined), 200);
      assert.doesNotMatch(loaded.text.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\//, file);
    }
    const head = ok(await send('HEAD', '/dashboard', undefined), 200);
    assert.equal(head.text, '');
    refused(await get('/dashboard/../summary', null), 404, 'not_found');
    assert.notEqual((await get('/dashboard/nothing', null)).status, 200);
  });
}
