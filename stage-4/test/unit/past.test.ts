import assert from "node:assert/strict";
import { test } from "node:test";
import { json, recordAnswer, shown } from "../../src/domain/answers.ts";
import { listExposures, recordOn, summarize } from "../../src/domain/queries.ts";
import type { Service } from "../../src/service/service.ts";
import { freshService, send, startService, temporaryFolder } from "./support.ts";

const NAMES = ["a", "b", "c", "e"].map((name) => `heron/${name}`);
const VERSIONS = ["1.0", "1.1", "2.0", "2.1", "3.0"];
const DEPLOYMENTS = ["d1", "d2"];

/** Numbers that look random and are the same on every run. */
function generator(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

/** What the three reads show for a day: exposures in pages of one size, summary and records. */
function seen(service: Service, day: number) {
  const { fleet } = service;
  const exposures: any[] = [];
  for (let after = null, more = true; more; ) {
    const page = listExposures(fleet, { deploymentIds: DEPLOYMENTS, after, limit: 3, ecosystem: null, day });
    exposures.push(...page.exposures);
    more = page.has_more;
    after = exposures.at(-1) ?? null;
  }
  const records = DEPLOYMENTS.map((id) => shown(recordAnswer(recordOn(fleet, id, day)).body));
  return shown(json(200, { exposures, records, summary: summarize(fleet, day) }).body) as any;
}

/** The summary worked out from the exposures themselves, as section 11 says. */
function addedUp(service: Service, { exposures, records }: any, day: number) {
  const summary = { day, open_exposures: 0, overdue: 0, exploited_open: 0, risk: 0 };
  for (const one of exposures) {
    const { severity } = service.fleet.advisories.get(one.advisory_id)!;
    const { criticality } = records[DEPLOYMENTS.indexOf(one.deployment_id)].deployment;
    summary.open_exposures += 1;
    summary.overdue += Number(one.overdue);
    summary.exploited_open += Number(one.exploited);
    summary.risk += criticality * severity * (one.exploited ? 10 : 1) * (one.overdue ? 5 : 1);
  }
  return summary;
}

/** One random request. Days go on slowly, with some jumps over days without a request. */
function step(service: Service, random: (below: number) => number, count: number): void {
  const day = service.fleet.day + (random(3) === 0 ? 1 + random(random(5) === 0 ? 40 : 2) : 0);
  const deployment_id = DEPLOYMENTS[random(2)]!;
  switch (random(6)) {
    case 0: {
      const fixed = VERSIONS[1 + random(4)]!;
      const ranges = [{ introduced: random(2) ? VERSIONS[0]! : null, fixed }];
      const severity = [95, 75, 50, 20][random(4)]!;
      send(service, {
        type: "advisory", advisory_id: `A${count}`, package: NAMES[random(4)]!, ranges, severity,
        likelihood: 5, day,
      });
      return;
    }
    case 1: {
      const ids = [...service.fleet.advisories.byId.keys()];
      if (ids.length > 0) send(service, { type: "exploited", advisory_id: ids[random(ids.length)]!, day });
      return;
    }
    case 2:
      send(service, { type: "change", deployment_id, criticality: 1 + random(5), day });
      return;
    default: {
      const packages = NAMES.filter(() => random(4) > 0).map((name) => {
        const version = VERSIONS[random(5)]!;
        return { package: name, version: random(3) ? version : `${version}.0` };
      });
      send(service, { type: "scan", deployment_id, packages, day });
    }
  }
}

test("every past day is shown as it was at its end, also after a restart and an import", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const random = generator(seed);
    const folder = temporaryFolder();
    const service = freshService(folder);
    for (const name of NAMES) {
      for (const version of VERSIONS) {
        const others = NAMES.filter((one) => one !== name && random(3) === 0);
        const requires = others.map((one) => ({ package: one, range: { introduced: null, fixed: null } }));
        send(service, { type: "release", package: name, version, requires, day: 0 });
      }
    }
    const ends = new Map<number, object>();
    for (let count = 0; count < 150; count++) {
      const { day } = service.fleet;
      const before = seen(service, day);
      step(service, random, count);
      if (service.fleet.day > day) ends.set(day, before);
    }
    const imported = freshService();
    imported.import(JSON.parse(service.export().toString()));
    assert.deepEqual(imported.export(), service.export());
    for (const copy of [service, startService(folder), imported]) {
      for (const [day, end] of ends) assert.deepEqual(seen(copy, day), end, `seed ${seed}, day ${day}`);
      for (let day = 0; day <= copy.fleet.day; day++) {
        const past = seen(copy, day);
        assert.deepEqual(past.summary, addedUp(copy, past, day), `seed ${seed}, day ${day}`);
      }
    }
  }
});
