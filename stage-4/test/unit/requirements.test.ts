import assert from "node:assert/strict";
import { test } from "node:test";
import { brokenRule } from "../../src/domain/plan-rules.ts";
import { Dependencies } from "../../src/domain/requirements.ts";
import { groupUpgrades } from "../../src/domain/upgrade-groups.ts";
import { readRelease } from "../../src/http/bodies.ts";
import type { Service } from "../../src/service/service.ts";
import { freshService, scan, send } from "./support.ts";

type Needs = Record<string, [introduced: string | null, fixed: string | null]>;

function release(service: Service, name: string, version: string, needs: Needs = {}) {
  const requires = Object.entries(needs).map(([other, [introduced, fixed]]) => ({
    package: `wren/${other}`, range: { introduced, fixed },
  }));
  return send(service, { type: "release", package: `wren/${name}`, version, requires, day: 0 });
}

/** What brings each package in, where every package of `needs` runs. */
function via(needs: Record<string, string[]>) {
  const running = Object.entries(needs).map(([name, others]) => ({
    written: "1.0.0",
    release: {
      package: `wren/${name}`, version: "1.0.0", day: 0, yanked: false,
      requires: others.map((other) => ({
        package: `wren/${other}`, range: { introduced: "9.0.0", fixed: null },
      })),
    },
  }));
  const dependencies = new Dependencies(running);
  return Object.fromEntries(Object.keys(needs).map((name) => [name, dependencies.via(`wren/${name}`)]));
}

test("via names the top-level packages that lead to a package, whether or not ranges hold", () => {
  assert.deepEqual(via({ worker: ["libz"], api: ["mid"], mid: ["libz"], libz: ["gone"], alone: [] }), {
    worker: ["worker"], api: ["api"], mid: ["api"], libz: ["api", "worker"], alone: ["alone"],
  });
});

test("a circle with nothing above it has no top-level package, one below a package does", () => {
  assert.deepEqual(via({ a: ["b"], b: ["a"], c: [] }), { a: [], b: [], c: ["c"] });
  assert.deepEqual(via({ a: ["b"], b: ["a"], top: ["a"] }), { a: ["top"], b: ["top"], top: ["top"] });
});

test("a release shows what it requires, as it was given", () => {
  const { body } = release(freshService(), "api", "1.0.0", { libz: ["1.0.0+x", null], b: [null, null] });
  assert.deepEqual(body.release.requires, [
    { package: "libz", range: { introduced: "1.0.0+x", fixed: null } },
    { package: "b", range: { introduced: null, fixed: null } },
  ]);
});

test("requires is checked like the rest of a body", () => {
  const any = { introduced: null, fixed: null };
  const read = (requires: unknown, ecosystem = "heron") =>
    readRelease({ ecosystem, package: "api", version: "1.0", day: 0, requires });
  const ten = Array.from({ length: 10 }, (_, i) => ({ package: `p${i}`, range: any }));
  assert.equal((read(ten) as any).requires[9].package, "heron/p9");
  assert.deepEqual((readRelease({ package: "api", version: "1.0.0", day: 0 }) as any).requires, []);
  for (const bad of [null, {}, "x", [...ten, { package: "q", range: any }], [{ package: "api", range: any }],
    [ten[0], ten[0]], [{ package: "b" }], [{ range: any }], [{ package: "b", range: null }], [null],
    [{ package: "b", range: any, ecosystem: "heron" }], [{ package: "B", range: any }],
    [{ package: "b", range: { introduced: "1.0" } }], [{ package: "b", range: { introduced: "2", fixed: "2.0" } }],
    [{ package: "b", range: { introduced: "1-1", fixed: null } }]]) {
    assert.throws(() => read(bad), { code: "validation_failed" }, JSON.stringify(bad));
  }
});

/** The example of the specification: both clients hold libz back until they move with it. */
function example() {
  const service = freshService();
  for (const version of ["1.0.0", "1.1.0", "2.0.0"]) release(service, "libz", version);
  for (const name of ["api", "worker"]) release(service, name, "1.0.0", { libz: [null, "1.1.0"] });
  release(service, "api", "2.0.0", { libz: ["1.1.0", null] });
  release(service, "worker", "2.0.0", { libz: ["1.1.0", "2.0.0"] });
  release(service, "api", "3.0.0", { missing: [null, null] });
  scan(service, "d1", 0, { "wren/libz": "1.0.0", "wren/api": "1.0.0", "wren/worker": "1.0.0" });
  return (moves: Record<string, string>, slots = 3) => {
    const upgrades = Object.entries(moves).map(([name, version]) =>
      ({ deployment_id: "d1", package: `wren/${name}`, version }));
    return brokenRule(service.fleet, 0, slots, groupUpgrades(upgrades));
  };
}

test("upgrades are judged by what holds after all of them", () => {
  const broken = example();
  assert.equal(broken({ libz: "1.1.0", api: "2.0.0", worker: "2.0.0" }), null);
  assert.match(broken({ libz: "2.0.0", api: "2.0.0", worker: "2.0.0" })!, /worker 2.0.0 on d1 requires/);
  assert.match(broken({ libz: "1.1.0", api: "2.0.0" })!, /worker 1.0.0 on d1 requires/);
  assert.match(broken({ libz: "1.1.0" })!, /requires another/);
  assert.match(broken({ api: "2.0.0" })!, /api 2.0.0 on d1 requires/);
  assert.match(broken({ api: "3.0.0" })!, /requires another wren\/missing/);
  assert.match(broken({ libz: "1.1.0", api: "2.0.0", worker: "2.0.0" }, 2)!, /3 slots/);
});

test("a requirement that was broken before forbids only upgrades it touches", () => {
  const service = freshService();
  for (const version of ["1.0.0", "2.0.0"]) release(service, "libz", version);
  release(service, "api", "1.0.0", { libz: ["2.0.0", null] });
  release(service, "other", "1.0.0");
  release(service, "other", "1.1.0");
  scan(service, "d1", 0, { "wren/libz": "1.0.0", "wren/api": "1.0.0", "wren/other": "1.0.0" });
  const broken = (name: string, version: string) =>
    brokenRule(service.fleet, 0, 1, groupUpgrades([{ deployment_id: "d1", package: `wren/${name}`, version }]));
  assert.equal(broken("other", "1.1.0"), null);
  assert.equal(broken("libz", "2.0.0"), null);
});
