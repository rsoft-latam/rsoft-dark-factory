import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { respond } from "../../src/http/app.ts";
import type { Service } from "../../src/service/service.ts";
import { freshService, startService, temporaryFolder } from "./support.ts";

/** An export of each earlier service, and the requests it got with its answers, byte by byte. */
const stages = ["stage-1", "stage-2", "stage-3"].map((name) => ({
  name,
  ...JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), "utf8")),
}));
const [stageOne, stageTwo, stageThree] = stages;

function moved(document: object, folder?: string): Service {
  const service = freshService(folder);
  service.import(document);
  return service;
}

/** The service itself, started again, and after one more export and import. */
function copies(document: object): Service[] {
  const folder = temporaryFolder();
  const service = moved(document, folder);
  return [service, startService(folder), moved(JSON.parse(service.export().toString()))];
}

function ask(service: Service, method: string, url: string, one: { token: string; key?: string; body?: object }) {
  const [path, query] = url.split("?");
  const body = Buffer.from(one.body ? JSON.stringify(one.body) : "");
  const { status, text } = respond(service, {
    method, path: path!.split("/").slice(1), query: new URLSearchParams(query),
    token: one.token, key: one.key ?? null, body,
  });
  return { status, text: text.toString() };
}

const read = (service: Service, url: string) => {
  const { status, text } = ask(service, "GET", url, { token: "ops" });
  return { status, body: JSON.parse(text) };
};

for (const { name, document, asked } of stages) {
  test(`every answer the ${name} service gave is repeated exactly`, () => {
    for (const service of copies(document)) {
      for (const one of asked) {
        const { status, text } = ask(service, "POST", one.path, one);
        assert.deepEqual([status, text], [one.status, one.text], one.key);
      }
    }
  });

  test(`a ${name} document that was changed is refused`, () => {
    const service = freshService();
    const changed = { ...document, state: document.state.replace("A1", "A2") };
    const relabelled = { ...document, format: "exposure-state/4" };
    for (const one of [changed, relabelled]) {
      assert.throws(() => service.import(one), { code: "validation_failed" });
    }
  });
}

test("the stage-2 fleet is shown as it was, and its past begins on its highest day", () => {
  for (const service of copies(stageTwo.document)) {
    const { exposures } = read(service, "/exposures").body;
    const withoutVia = exposures.map(({ via, accepted_until, ...rest }: any) => {
      assert.deepEqual([via, accepted_until], [["libz"], null]);
      return rest;
    });
    assert.deepEqual(withoutVia, stageTwo.shown.exposures.exposures);
    assert.deepEqual(read(service, "/summary").body, stageTwo.shown.summary);
    assert.deepEqual(read(service, "/deployments/d1").body, stageTwo.shown.deployment);
    for (const path of ["/exposures", "/summary", "/deployments/d1"]) {
      assert.equal(read(service, `${path}?as_of=7`).status, 422);
      assert.deepEqual(read(service, `${path}?as_of=8`), read(service, path));
    }
  }
});

test("the day an older service ended on can still be read when days have passed", () => {
  const last = stageTwo.shown;
  for (const service of copies(stageTwo.document)) {
    const scan = { day: 20, packages: [] };
    ask(service, "POST", "/deployments/d1/scans", { token: "scanner", key: "new", body: scan });
    assert.deepEqual(read(service, "/summary?as_of=8").body, last.summary);
    assert.deepEqual(read(service, "/deployments/d1?as_of=8").body, last.deployment);
    const past = read(service, "/exposures?as_of=8").body.exposures;
    assert.deepEqual(past.map((one: any) => one.opened_day), last.exposures.exposures.map((one: any) => one.opened_day));
    assert.equal(read(service, "/summary?as_of=20").body.open_exposures, 1);
  }
});

test("a stage-1 quarter goes on, with every package in plain", () => {
  const service = moved(stageOne.document);
  assert.deepEqual(service.fleet.exposures.all(service.fleet.day)[0], {
    deployment_id: "d1", advisory_id: "A1", package: "plain/libz", version: "1.0.0",
    opened_day: 2, fix_by: 32, accepted_until: null,
  });
  assert.equal(read(service, "/exposures?as_of=6").status, 422);
  assert.equal(read(service, "/exposures?as_of=7").body.exposures.length, 2);
});

/** What the stage-3 service showed, in the form of this one. */
function withAcceptance({ exposures, has_more }: any) {
  return { exposures: exposures.map((one: any) => ({ ...one, accepted_until: null })), has_more };
}

test("every day of the stage-3 service is shown as it showed it", () => {
  for (const service of copies(stageThree.document)) {
    ask(service, "POST", "/releases", {
      token: "feed", key: "later", body: { package: "new", version: "1.0.0", day: 30 },
    });
    for (const { day, exposures, summary, deployments } of stageThree.shown) {
      assert.deepEqual(read(service, `/exposures?as_of=${day}`).body, withAcceptance(exposures));
      assert.deepEqual(read(service, `/summary?as_of=${day}`).body, summary);
      deployments.forEach((shown: any, i: number) => {
        assert.deepEqual(read(service, `/deployments/d${i + 1}?as_of=${day}`).body, shown);
      });
    }
    assert.equal(read(service, "/summary?as_of=3&known=7").status, 422);
    assert.equal(read(service, "/summary?as_of=3&known=8").status, 200);
  }
});

test("after taking over a service no scan may be dated before its highest day", () => {
  const scan = (service: Service, day: number) =>
    ask(service, "POST", "/deployments/d1/scans", {
      token: "scanner", key: `late-${day}`, body: { day, packages: [] },
    });
  for (const service of copies(stageThree.document)) {
    ask(service, "POST", "/releases", {
      token: "feed", key: "later", body: { package: "new", version: "1.0.0", day: 10 },
    });
    assert.equal(JSON.parse(scan(service, 7).text).error.code, "stale_time");
    const before = read(service, "/exposures?as_of=8").body.exposures.length;
    assert.equal(scan(service, 8).status, 200);
    assert.equal(read(service, "/exposures?as_of=8").body.exposures.length, before - 1);
    assert.equal(read(service, "/exposures?as_of=8&known=8").body.exposures.length, before);
  }
});

test("a document with a seal that fits but a state that cannot be read changes nothing", () => {
  const service = freshService();
  const before = service.export().toString();
  for (const state of ["{}", "[]", "nonsense", '{"teams":[],"deployments":[]}']) {
    for (const format of ["exposure-state/1", "exposure-state/3", "exposure-state/4"]) {
      const seal = createHash("sha256").update(`${format}\n${state}`).digest("base64url");
      assert.throws(() => service.import({ format, seal, state }), { code: "validation_failed" });
    }
  }
  assert.equal(service.export().toString(), before);
});

test("after taking over a service an exploit can be found to have begun before its last day", () => {
  for (const { name, document } of stages) {
    const unflagged = { advisory_id: "A9", package: "libq", ranges: [{ introduced: null, fixed: null }] };
    for (const service of copies(document)) {
      const { day } = service.fleet;
      const post = (url: string, token: string, body: object) =>
        ask(service, "POST", url, { token, key: `${name}${url}`, body });
      const feed = name === "stage-1" ? "feed-2" : "feed";
      post("/advisories", feed, { ...unflagged, severity: 50, likelihood: 1, day });
      const flag = { day: day + 3, since: day };
      assert.equal(post("/advisories/A9/exploited", feed, flag).status, 200, name);
      const { body } = read(service, `/summary?as_of=${day}`);
      const { exposures } = read(service, `/exposures?as_of=${day}`).body;
      const isOpen = exposures.filter((one: any) => one.advisory_id === "A9");
      assert.ok(isOpen.every((one: any) => one.exploited));
      assert.equal(body.exploited_open, exposures.filter((one: any) => one.exploited).length);
    }
  }
});
