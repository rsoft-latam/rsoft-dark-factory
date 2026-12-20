import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, advisoryBody, change, exploit, exposures, get, invalid, ok, plan, post, refused, release, reset, scan, scanBody, send,
  summary,
} from './client.ts';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const exported = async (): Promise<string> => ok(await send('GET', '/_test/export', undefined), 200).text;
const load = (raw: string) => send('POST', '/_test/import', undefined, { raw });

const sorted = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
};

/** Every way to change one thing in the document, at most `most` of them spread over it. */
function edits(text: string, most: number): [string, string][] {
  const places: (string | number)[][] = [];
  const walk = (value: Json, path: (string | number)[]): void => {
    places.push(path);
    if (value !== null && typeof value === 'object') {
      for (const key of Object.keys(value)) walk((value as Record<string, Json>)[key], [...path, Array.isArray(value) ? Number(key) : key]);
    }
  };
  walk(JSON.parse(text), []);
  const step = Math.max(1, Math.floor(places.length / most));
  return places.filter((_, i) => i > 0 && i % step === 0).map((path) => {
    const copy = JSON.parse(text);
    let holder = copy;
    for (const key of path.slice(0, -1)) holder = holder[key];
    const last = path.at(-1) as string | number;
    const old = holder[last];
    if (typeof old === 'number') holder[last] = old + 1;
    else if (typeof old === 'string') holder[last] = `${old}0`;
    else if (typeof old === 'boolean') holder[last] = !old;
    else if (old === null) holder[last] = 0;
    else if (Array.isArray(holder)) holder.splice(Number(last), 1);
    else delete holder[last];
    return [`${path.join('.')} changed`, JSON.stringify(copy)];
  });
}

export default function (): void {
  beforeEach(() => reset());

  /** A state with something of everything §13 names. */
  async function fill(): Promise<void> {
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await release('libz', version);
    await release('liby', '1.0.0');
    await advise('A1', { severity: 90 });
    await advise('A2', { severity: 40, day: 1 });
    await scan('d1', 1, { libz: '1.2.0' });
    await scan('d1', 2, { libz: '1.0.0', liby: '1.0.0' });
    await scan('d3', 3, { libz: '1.1.0' });
    await exploit('A2', 3);
    await change('d1', { day: 4, criticality: 5, windows: [5, 2] });
    ok(await post('/tokens', { team_id: 't1', token: 'tok-t1-b', day: 4 }, { token: TOKENS.ops, key: 'rotate' }), 200);
    ok(await post('/plans', { day: 5, slots: 2 }, { token: TOKENS.ops, key: 'plan' }), 201);
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 6 }, { token: TOKENS.feed, key: 'twice' }), 409, 'already_released');
  }

  const look = async (): Promise<unknown[]> => [
    await summary(), await exposures(), await exposures('', 'tok-t1-b'),
    (await get('/deployments/d1')).json, (await get('/deployments/d2')).json, (await get('/deployments/d3')).json,
    (await get('/advisories/A1')).json, (await get('/advisories/A2')).json,
  ];

  test('an import behaves as the exporting service would have', async () => {
    await fill();
    const before = await look();
    const text = await exported();
    const planned = await post('/plans', { day: 5, slots: 2 }, { token: TOKENS.ops, key: 'plan' });
    await reset({ deployments: [{ deployment_id: 'other', team_id: 't2', criticality: 1, windows: [6] }] });

    ok(await load(text), 204);
    assert.deepEqual(await look(), before);
    // completed responses, also refusals
    const again = await post('/plans', { day: 5, slots: 2 }, { token: TOKENS.ops, key: 'plan' });
    assert.deepEqual([again.status, again.json], [planned.status, planned.json]);
    refused(await post('/releases', { package: 'libz', version: '1.0.0', day: 6 }, { token: TOKENS.feed, key: 'twice' }), 409, 'already_released');
    refused(await post('/plans', { day: 9, slots: 2 }, { token: TOKENS.ops, key: 'plan' }), 409, 'idempotency_key_reuse');
    // tokens, held and formerly held
    refused(await get('/deployments/d1', TOKENS.t1), 401, 'unauthenticated');
    refused(await post('/tokens', { team_id: 't2', token: TOKENS.t1, day: 5 }, { token: TOKENS.ops }), 409, 'token_taken');
    // releases, advisories, plans and the highest day
    refused(await post('/releases', { package: 'libz', version: '1.1.0', day: 5 }, { token: TOKENS.feed }), 409, 'already_released');
    refused(await post('/advisories', advisoryBody('A1', { day: 5 }), { token: TOKENS.feed }), 409, 'already_exists');
    refused(await post('/plans', { day: 5, slots: 0 }, { token: TOKENS.ops }), 409, 'already_planned');
    refused(await post('/plans', { day: 4, slots: 0 }, { token: TOKENS.ops }), 409, 'stale_time');
    assert.deepEqual(await look(), before);
    // and it goes on
    await scan('d3', 10, { libz: '1.2.0' });
    assert.deepEqual((await exposures()).map((e: { deployment_id: string; opened_day: number }) => [e.deployment_id, e.opened_day]), [['d1', 2], ['d1', 2]]);
  });

  test('the next plans are the same on both sides', async () => {
    await fill();
    const text = await exported();
    const run = async () => [await plan(9, 1), await plan(12, 3), await plan(40, 5)];
    const first = await run();
    ok(await load(text), 204);
    assert.deepEqual(await run(), first);
  });

  test('a document parsed and written again by another library is still accepted', async () => {
    await fill();
    const before = await look();
    const document = JSON.parse(await exported());
    await reset();
    ok(await load(JSON.stringify(sorted(document), null, 2)), 204);
    assert.deepEqual(await look(), before);
    // non-ASCII written as escapes, or not, is the same document
    ok(await load(JSON.stringify(document).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)), 204);
    assert.deepEqual(await look(), before);
  });

  test('an export is JSON, does not change the state, and an empty service has one too', async () => {
    const empty = await exported();
    await fill();
    const before = await look();
    JSON.parse(await exported());
    assert.deepEqual(await look(), before);
    ok(await load(empty), 204);
    assert.deepEqual(await summary(), { day: 0, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 });
    refused(await get('/advisories/A1'), 404, 'not_found');
  });

  test('a document the service did not produce is 422 and changes nothing', async () => {
    await fill();
    const text = await exported();
    await post('/deployments/d2/scans', scanBody(6, { libz: '1.0.0' }), { token: TOKENS.scanner });
    const before = await look();
    for (const raw of ['', '{', 'null', '[]', '{}', '0', '"x"', '{"version":1}', JSON.stringify({ teams: [], deployments: [] }), text.slice(0, -2)]) {
      invalid(await load(raw), `import of ${raw.slice(0, 40)}`);
    }
    invalid(await load(JSON.stringify({ ...JSON.parse(text), extra: 1 })), 'an added field');
    for (const [about, raw] of edits(text, 60)) invalid(await load(raw), about);
    assert.deepEqual(await look(), before);
  });
}
