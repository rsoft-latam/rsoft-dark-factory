import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advise, advisoryBody, exploit, exposures, get, invalid, ok, post, refused, release, reset, scan } from './client.ts';

const feed = { token: TOKENS.feed };

export default function (): void {
  beforeEach(() => reset());

  test('a release is accepted once', async () => {
    const body = { package: 'libz', version: '1.2.0', day: 0 };
    assert.deepEqual(ok(await post('/releases', body, feed), 201).json, { release: { ecosystem: 'plain', ...body, requires: [] } });
    refused(await post('/releases', body, feed), 409, 'already_released');
    refused(await post('/releases', { ...body, day: 3 }, feed), 409, 'already_released');
    await release('libz', '1.1.0', 1); // an older version may come later
    await release('other', '1.2.0', 1);
  });

  test('an advisory is returned as it was published', async () => {
    const ranges = [{ introduced: '3.0.0', fixed: null }, { introduced: null, fixed: '1.2.0' }];
    const expected = {
      advisory_id: 'A1', ecosystem: 'plain', package: 'not-released-yet', ranges, severity: 75, likelihood: 120, published_day: 3, exploited_day: null, amended_day: null, withdrawn_day: null,
    };
    const reply = ok(await post('/advisories', advisoryBody('A1', { package: 'not-released-yet', ranges, day: 3 }), feed), 201);
    assert.deepEqual(reply.json, { advisory: expected });
    assert.deepEqual(ok(await get('/advisories/A1'), 200).json, { advisory: expected });
    refused(await post('/advisories', advisoryBody('A1', { package: 'other', day: 3 }), feed), 409, 'already_exists');
    assert.deepEqual((await get('/advisories/A1')).json, { advisory: expected });
    refused(await get('/advisories/A2'), 404, 'not_found');
  });

  test('limits of ranges, severity and likelihood', async () => {
    const range = { introduced: null, fixed: '1.0.0' };
    const good: Record<string, unknown>[] = [
      { ranges: Array(10).fill(range) }, { severity: 0 }, { severity: 100 }, { likelihood: 0 }, { likelihood: 1000 },
    ];
    for (const [i, more] of good.entries()) await advise(`ok${i}`, more);
    const bad: Record<string, unknown>[] = [
      { ranges: [] }, { ranges: Array(11).fill(range) }, { ranges: range }, { ranges: [null] }, { ranges: [[]] },
      { ranges: [{}] }, { ranges: [{ introduced: null }] }, { ranges: [{ fixed: '1.0.0' }] },
      { severity: -1 }, { severity: 101 }, { severity: 7.5 }, { severity: '75' }, { severity: true },
      { likelihood: -1 }, { likelihood: 1001 }, { likelihood: 0.5 }, { likelihood: '1' },
    ];
    for (const more of bad) invalid(await post('/advisories', advisoryBody('bad', more), feed), JSON.stringify(more));
    refused(await get('/advisories/bad'), 404, 'not_found');
  });

  test('an advisory is flagged exploited once', async () => {
    await advise('A1', { day: 3 });
    const before = (await get('/advisories/A1')).json.advisory;
    const reply = ok(await post('/advisories/A1/exploited', { day: 9 }, feed), 200);
    assert.deepEqual(reply.json, { advisory: { ...before, exploited_day: 9 } });
    assert.deepEqual((await get('/advisories/A1')).json, reply.json);
    refused(await post('/advisories/A1/exploited', { day: 10 }, feed), 409, 'already_exploited');
    assert.deepEqual((await get('/advisories/A1')).json, reply.json);
    refused(await post('/advisories/A2/exploited', { day: 10 }, feed), 404, 'not_found');
    await advise('A3', { day: 10 });
    for (const body of [{}, { day: 10, extra: 1 }, { day: '10' }, { day: -1 }]) {
      invalid(await post('/advisories/A3/exploited', body, feed), JSON.stringify(body));
    }
  });

  test('flagging shows on the open exposures', async () => {
    await release('libz', '1.0.0');
    await advise('A1');
    await scan('d1', 0, { libz: '1.0.0' });
    assert.equal((await exposures())[0].exploited, false);
    await exploit('A1', 2);
    assert.equal((await exposures())[0].exploited, true);
  });
}
