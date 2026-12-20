import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  TOKENS, advise, change, exposures, get, invalid, ok, plan, post, refused, release, reset, scan, scanBody, summary,
} from './client.ts';

const scanner = { token: TOKENS.scanner };
const ops = { token: TOKENS.ops };
const deployment = async (id: string) => ok(await get(`/deployments/${id}`), 200).json.deployment;

export default function (): void {
  beforeEach(() => reset());

  test('a scan replaces everything the deployment runs', async () => {
    for (const name of ['b', 'a-b', 'ab', 'a0', 'a']) await release(name, '1.0.0');
    await release('a', '2.0.0');
    const first = await scan('d1', 4, { b: '1.0.0', ab: '1.0.0', 'a-b': '1.0.0', a0: '1.0.0', a: '1.0.0' });
    const expected = {
      deployment_id: 'd1', team_id: 't1', criticality: 3, windows: [0, 3],
      // character by character: "-" before "0" before "b"
      packages: ['a', 'a-b', 'a0', 'ab', 'b'].map((name) => ({ ecosystem: 'plain', package: name, version: '1.0.0' })),
      last_scan_day: 4,
    };
    assert.deepEqual(first.json, { deployment: expected });
    assert.deepEqual(await deployment('d1'), expected);

    await scan('d1', 5, { a: '2.0.0' });
    assert.deepEqual(await deployment('d1'), { ...expected, packages: [{ ecosystem: 'plain', package: 'a', version: '2.0.0' }], last_scan_day: 5 });
    await scan('d1', 6, { a: '1.0.0' }); // a scan may also report an older version
    assert.deepEqual((await deployment('d1')).packages, [{ ecosystem: 'plain', package: 'a', version: '1.0.0' }]);
    await scan('d1', 7, {});
    assert.deepEqual(await deployment('d1'), { ...expected, packages: [], last_scan_day: 7 });
    assert.equal((await deployment('d2')).last_scan_day, null);
  });

  test('an invalid scan changes nothing', async () => {
    await release('libz', '1.0.0');
    await scan('d1', 1, { libz: '1.0.0' });
    const before = await deployment('d1');
    const one = { package: 'libz', version: '1.0.0' };
    const path = '/deployments/d1/scans';
    for (const packages of [[one, one], [one, { ...one, version: '9.0.0' }], {}, 'libz', [null], ['libz'], [{ package: 'libz' }], [{ version: '1.0.0' }]]) {
      invalid(await post(path, { day: 2, packages }, scanner), JSON.stringify(packages));
    }
    refused(await post(path, scanBody(2, { libz: '1.0.1' }), scanner), 409, 'unknown_release');
    refused(await post(path, scanBody(2, { libz: '1.0.0', nolib: '1.0.0' }), scanner), 409, 'unknown_release');
    refused(await post(path, scanBody(2, { constructor: '1.0.0' }), scanner), 409, 'unknown_release');
    refused(await post('/deployments/nope/scans', scanBody(2, {}), scanner), 404, 'not_found');
    assert.deepEqual(await deployment('d1'), before);
    assert.equal((await summary()).day, 1);
  });

  test('a change gives the deployment new values', async () => {
    const path = '/deployments/d1/changes';
    const before = await deployment('d1');
    const both = ok(await post(path, { day: 20, criticality: 5, windows: [4, 1] }, ops), 200);
    assert.deepEqual(both.json, { deployment: { ...before, criticality: 5, windows: [4, 1] } });
    assert.deepEqual(await deployment('d1'), both.json.deployment);
    await change('d1', { day: 21, criticality: 1 });
    assert.deepEqual(await deployment('d1'), { ...before, criticality: 1, windows: [4, 1] });
    await change('d1', { day: 22, windows: [6] });
    assert.deepEqual(await deployment('d1'), { ...before, criticality: 1, windows: [6] });

    const bad: Record<string, unknown>[] = [
      {}, { criticality: 0 }, { criticality: 6 }, { criticality: '3' }, { criticality: null }, { criticality: null, windows: [1] },
      { windows: [] }, { windows: [7] }, { windows: [1, 1] }, { windows: null }, { windows: null, criticality: 3 },
      { criticality: 3, team_id: 't2' },
    ];
    for (const more of bad) invalid(await post(path, { day: 23, ...more }, ops), JSON.stringify(more));
    refused(await post('/deployments/nope/changes', { day: 23, criticality: 3 }, ops), 404, 'not_found');
    assert.deepEqual(await deployment('d1'), { ...before, criticality: 1, windows: [6] });
  });

  test('a change moves the weight and the windows, not the fix-by day', async () => {
    await release('libz', '1.0.0');
    await release('libz', '1.2.0');
    await advise('A1', { severity: 70 });
    await scan('d1', 1, { libz: '1.0.0' });
    const before = await exposures();
    assert.equal((await summary()).risk, 3 * 70);
    await change('d1', { day: 2, criticality: 5, windows: [5] });
    assert.deepEqual(await exposures(), before);
    assert.equal((await summary()).risk, 5 * 70);
    assert.deepEqual(await plan(3, 5), []); // 3 was one of the old windows
    assert.deepEqual(await plan(5, 5), [{ deployment_id: 'd1', ecosystem: 'plain', package: 'libz', version: '1.2.0' }]);
  });
}
