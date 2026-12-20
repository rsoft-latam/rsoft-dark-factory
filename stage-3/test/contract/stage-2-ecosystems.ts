import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TOKENS, advisoryBody, get, invalid, ok, post, refused, reset, type Reply } from './client.ts';
import { random } from './random.ts';
import { ECOSYSTEMS, compare, rewritten, someVersion, type Ecosystem } from './versions.ts';

const feed = { token: TOKENS.feed };
const scanner = { token: TOKENS.scanner };
const release = (ecosystem: string | undefined, name: string, version: string, day = 0): Promise<Reply> =>
  post('/releases', { ...(ecosystem === undefined ? {} : { ecosystem }), package: name, version, day }, feed);
const advise = (id: string, ecosystem: string, more: Record<string, unknown> = {}): Promise<Reply> =>
  post('/advisories', advisoryBody(id, { ecosystem, ...more }), feed);
const scan = (id: string, day: number, packages: object[]): Promise<Reply> =>
  post(`/deployments/${id}/scans`, { day, packages }, scanner);
const open = async (query = ''): Promise<{ advisory_id: string; ecosystem: string; version: string; opened_day: number }[]> =>
  ok(await get(`/exposures${query}`), 200).json.exposures;

export default function (): void {
  beforeEach(() => reset());

  test('the same name in two ecosystems is two packages', async () => {
    assert.deepEqual(ok(await release('heron', 'libz', '2.0'), 201).json, { release: { ecosystem: 'heron', package: 'libz', version: '2.0', day: 0, requires: [] } });
    ok(await release('crane', 'libz', '2.0'), 201);
    ok(await release(undefined, 'libz', '2.0.0'), 201);
    refused(await release('plain', 'libz', '2.0.0'), 409, 'already_released');
    refused(await scan('d1', 0, [{ ecosystem: 'wren', package: 'libz', version: '2.0.0' }]), 409, 'unknown_release');
    const range = [{ introduced: null, fixed: null }];
    const published = ok(await advise('A1', 'heron', { ranges: range }), 201).json.advisory;
    assert.deepEqual([published.ecosystem, published.package], ['heron', 'libz']);
    ok(await advise('A2', 'crane', { ranges: range }), 201);
    ok(await advise('A3', 'plain', { ranges: range }), 201);
    const packages = [{ package: 'libz', version: '2.0.0' }, { ecosystem: 'heron', package: 'libz', version: '2.0' }, { ecosystem: 'crane', package: 'libz', version: '2.0' }];
    const { deployment } = ok(await scan('d1', 0, packages), 200).json;
    assert.deepEqual(deployment.packages.map((p: { ecosystem: string }) => p.ecosystem), ['crane', 'heron', 'plain']);
    assert.deepEqual((await open()).map((e) => [e.advisory_id, e.ecosystem]), [['A1', 'heron'], ['A2', 'crane'], ['A3', 'plain']]);
    for (const [e, id] of [['heron', 'A1'], ['crane', 'A2'], ['plain', 'A3']]) assert.deepEqual((await open(`?ecosystem=${e}`)).map((x) => x.advisory_id), [id]);
    assert.deepEqual(await open('?ecosystem=wren'), []);
    assert.deepEqual((await open('?ecosystem=crane&deployment_id=d1&after=d1/A1&limit=1')).map((x) => x.advisory_id), ['A2']);
    ok(await scan('d1', 1, [packages[2]]), 200);
    assert.deepEqual((await open()).map((e) => e.advisory_id), ['A2']);
  });

  test('packages are in order of ecosystem, then name', async () => {
    const all: [string, string][] = [['wren', 'a'], ['plain', 'b'], ['plain', 'a-b'], ['plain', 'a0'], ['heron', 'z'], ['crane', 'z'], ['crane', 'a']];
    for (const [e, p] of all) ok(await release(e, p, '1.0.0'), 201);
    const { deployment } = ok(await scan('d1', 0, all.map(([ecosystem, p]) => ({ ecosystem, package: p, version: '1.0.0' }))), 200).json;
    assert.deepEqual(deployment.packages.map((p: { ecosystem: string; package: string }) => `${p.ecosystem} ${p.package}`),
      ['crane a', 'crane z', 'heron z', 'plain a-b', 'plain a0', 'plain b', 'wren a']);
  });

  test('any other ecosystem is 422', async () => {
    for (const ecosystem of ['', 'Heron', 'heron ', 'npm', 'constructor', null, 1, ['heron'], {}]) {
      const about = JSON.stringify(ecosystem);
      invalid(await post('/releases', { ecosystem, package: 'libz', version: '1.0.0', day: 0 }, feed), `release ${about}`);
      invalid(await post('/advisories', { ...advisoryBody('A1'), ecosystem }, feed), `advisory ${about}`);
      invalid(await scan('d1', 0, [{ ecosystem, package: 'libz', version: '1.0.0' }]), `scan ${about}`);
      invalid(await post('/yanks', { ecosystem, package: 'libz', version: '1.0.0', day: 0 }, feed), `yank ${about}`);
    }
    for (const ecosystem of ['', 'npm', 'HERON', 'heron,crane']) invalid(await get(`/exposures?ecosystem=${ecosystem}`), ecosystem);
  });

  test('a package listed twice, with plain written out or not', async () => {
    ok(await release('plain', 'libz', '1.0.0'), 201);
    invalid(await scan('d1', 0, [{ package: 'libz', version: '1.0.0' }, { ecosystem: 'plain', package: 'libz', version: '1.0.0' }]));
  });

  const texts: Record<Ecosystem, { good: string[]; bad: string[] }> = {
    plain: { good: ['0.0.0', '999999999.0.0'], bad: ['1.0', '1.0.0-rc.1', '1.0.0+b', '1!1.0.0', '1:1.0.0'] },
    wren: {
      good: ['1.4.0', '1.4.0-rc.2', '1.4.0+exp.7', '1.4.0-rc.2+exp.7', '1.0.0--', '1.0.0-0', '1.0.0+007', '1.0.0-0a', '1.0.0-a-b.-', '1.0.0+-', `1.0.0-${'a'.repeat(58)}`],
      bad: ['1.4', '1.4.0-', '1.4.0+', '1.4.0-a..b', '1.4.0-01', '1.4.0-rc.01', '1.4.0-1234567890', '1.4.0+a+b', '1.4.0-a_b', '1.4.0-.a', '1.4.0+a.', '01.4.0',
        '1.4.0.1', 'v1.4.0', '1.4.0 ', '1.4.0-é', `1.0.0-${'a'.repeat(59)}`],
    },
    heron: {
      good: ['2', '2.0', '1.4.2', '1!0.3', '2.0rc1', '2.0.post3', '3.1.dev0', '1.2.3.4.5', '0!0', '1a0', '1b10'],
      bad: ['', '1.2.3.4.5.6', '2.0.', '.2', '2..0', '02.0', '2.01', '2.0rc', '2.0rc01', '2.0post3', '2.0dev1', '2.0.rc1', '2.0c1', '2.0RC1', '2.0a1.post1', '2.0.post1.dev1',
        '2.0-1', '2.0+local', '!2.0', '1!', '01!2.0', '1!1!2', '1234567890.0', '2.0.post1234567890', '2.0 ', 'v2.0'],
    },
    crane: {
      good: ['1.2', '1.2-3', '2:0.9~rc1-1', '1.10+dfsg.1', '0', '007', '1~', '1-~', '1-a', '1.', '0:1', `1${'a'.repeat(63)}`],
      bad: ['', 'a1', '~1', '.1', '1-', '1-2-3', ':1', '1:', '1:2:3', '01:2', '1234567890:1', '1234567890', '1.2-1234567890', '1.0000000001', '1_2', '1.2 ', 'x:1', `1${'a'.repeat(64)}`],
    },
  };
  for (const ecosystem of ECOSYSTEMS) {
    test(`${ecosystem}: what is a version`, async () => {
      const { good, bad } = texts[ecosystem];
      for (const [i, version] of good.entries()) {
        const reply = ok(await release(ecosystem, `good-${i}`, version), 201); // each under its own name: some are the same version
        assert.equal(reply.json.release.version, version);
      }
      for (const version of bad) {
        const about = JSON.stringify(version);
        invalid(await release(ecosystem, 'libz', version), `release ${about}`);
        invalid(await scan('d1', 0, [{ ecosystem, package: 'libz', version }]), `scan ${about}`);
        invalid(await advise('A1', ecosystem, { ranges: [{ introduced: version, fixed: null }] }), `introduced ${about}`);
        invalid(await advise('A1', ecosystem, { ranges: [{ introduced: null, fixed: version }] }), `fixed ${about}`);
        invalid(await post('/yanks', { ecosystem, package: 'libz', version, day: 0 }, feed), `yank ${about}`);
      }
    });
  }

  const ordered: Record<Ecosystem, string[][]> = {
    plain: [['1.9.0'], ['1.10.0'], ['2.0.0']],
    wren: [
      ['1.0.0--'], ['1.0.0-RC'], ['1.0.0-alpha'], ['1.0.0-alpha.beta'], ['1.0.0-alpha.1'], ['1.0.0-alpha.1.x'], ['1.0.0-rc'], ['1.0.0-rc.a'], ['1.0.0-rc.2', '1.0.0-rc.2+b.1'],
      ['1.0.0-rc.10'], ['1.0.0-0'], ['1.0.0-1'], ['1.0.0', '1.0.0+exp.7', '1.0.0+-'], ['1.0.1-a'],
    ],
    heron: [
      ['1.0.dev0', '1.dev0'], ['1.0.dev2', '0!1.0.0.0.0.dev2'], ['1.0a1'], ['1.0a10'], ['1.0b1'], ['1.0rc1', '1rc1'], ['1', '1.0', '1.0.0.0.0', '0!1.0'], ['1.0.post0'], ['1.0.post1', '1.post1'],
      ['1.0.1.dev1'], ['1.2'], ['1.10'], ['1!0.1'], ['2!0'],
    ],
    crane: [
      ['1~~'], ['1~~a'], ['1~'], ['1~a'], ['1', '1-0', '1-00', '0:1', '01', '001-0'], ['1-1~'], ['1-1'], ['1-1.1'], ['1Z'], ['1a', '1a0', '1a00-0'], ['1a1'], ['1ab'], ['1a.1'], ['1a+1'],
      ['1.~'], ['1.', '1.0'], ['1.2', '1.02'], ['1.10'], ['1+'], ['1+dfsg'], ['2'], ['1:0'],
    ],
  };
  for (const ecosystem of ECOSYSTEMS) {
    test(`${ecosystem}: the order, and equal versions written differently`, async () => {
      const flat = ordered[ecosystem].flatMap((same, rank) => same.map((v): [string, number] => [v, rank]));
      let id = 0;
      for (const [a, x] of flat) {
        for (const [b, y] of flat) {
          const order = Math.sign(x - y);
          assert.equal(Math.sign(compare(ecosystem, a, b)), order, `the suite's own order of ${a} and ${b}`);
          const reply = await advise(`O${id++}`, ecosystem, { ranges: [{ introduced: a, fixed: b }] });
          assert.equal(reply.status, order < 0 ? 201 : 422, `${a} ${order < 0 ? 'is older than' : 'is not older than'} ${b}: ${reply.text}`);
        }
      }
    });

    test(`${ecosystem}: made-up pairs of versions are in the order of the specification`, async () => {
      const below = random(77);
      const pairs = Array.from({ length: 600 }, () => {
        const a = someVersion(ecosystem, below);
        return [a, below(4) === 0 ? rewritten(ecosystem, a, below) : someVersion(ecosystem, below)];
      }).flatMap(([a, b]) => [[a, b], [b, a]]);
      let next = 0;
      await Promise.all(Array.from({ length: 16 }, async () => {
        while (next < pairs.length) {
          const index = next++;
          const [a, b] = pairs[index];
          const reply = await advise(`P${index}`, ecosystem, { ranges: [{ introduced: a, fixed: b }] });
          const order = compare(ecosystem, a, b);
          assert.equal(reply.status, order < 0 ? 201 : 422, `${a} against ${b} is ${order}: ${reply.text}`);
        }
      }));
    });
  }

  test('the same version is the same release, however it is written', async () => {
    const cases: [string, string, string][] = [
      ['heron', '2.0', '2.0.0'], ['heron', '1.0', '0!1'], ['wren', '1.0.0', '1.0.0+b1'], ['crane', '1.0', '0:1.0-0'], ['crane', '1.0a', '1.0a0'], ['crane', '1.2', '01.02'],
    ];
    for (const [i, [ecosystem, first, second]] of cases.entries()) {
      const name = `p${i}`;
      ok(await release(ecosystem, name, first, 10 * i), 201);
      refused(await release(ecosystem, name, second, 10 * i), 409, 'already_released', `${first} then ${second}`);
      ok(await advise(`A${i}`, ecosystem, { package: name, ranges: [{ introduced: second, fixed: null }], day: 10 * i }), 201);
      // a scan may write it either way; records keep what the latest scan wrote
      for (const [day, version] of [first, second, first].entries()) {
        const { deployment } = ok(await scan('d1', 10 * i + day, [{ ecosystem, package: name, version }]), 200).json;
        assert.deepEqual(deployment.packages, [{ ecosystem, package: name, version }]);
        const [one] = await open();
        assert.deepEqual([one.advisory_id, one.version, one.opened_day], [`A${i}`, version, 10 * i]);
      }
    }
  });
}
