import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, inRanges, parseVersion } from "../../src/version.ts";

test("a version is three numbers of at most nine digits without leading zeroes", () => {
  assert.deepEqual(parseVersion("0.10.999999999"), [0, 10, 999999999]);
  for (const bad of ["1.2", "1.2.3.4", "01.2.3", "1.2.03", "1.2.3\n", " 1.2.3", "v1.2.3", "1.2.3-a",
    "1.2.1234567890", "-1.2.3", "1..3", "", "١.2.3", 1, null, undefined, ["1.2.3"]]) {
    assert.equal(parseVersion(bad), null, JSON.stringify(bad));
  }
});

test("versions compare as numbers, component by component", () => {
  assert.ok(compareVersions("1.10.0", "1.9.0") > 0);
  assert.ok(compareVersions("1.9.9", "2.0.0") < 0);
  assert.ok(compareVersions("1.0.999999999", "1.0.999999998") > 0);
  assert.equal(compareVersions("3.2.1", "3.2.1"), 0);
});

test("a range includes introduced and excludes fixed", () => {
  const range = [{ introduced: "1.0.0", fixed: "1.2.0" }];
  assert.equal(inRanges("1.0.0", range), true);
  assert.equal(inRanges("1.1.9", range), true);
  assert.equal(inRanges("1.2.0", range), false);
  assert.equal(inRanges("0.9.9", range), false);
});

test("null leaves a side of the range open, and any range is enough", () => {
  assert.equal(inRanges("0.0.0", [{ introduced: null, fixed: "1.0.0" }]), true);
  assert.equal(inRanges("9.0.0", [{ introduced: "2.0.0", fixed: null }]), true);
  assert.equal(inRanges("9.0.0", [{ introduced: null, fixed: null }]), true);
  const gap = [{ introduced: null, fixed: "1.0.0" }, { introduced: "2.0.0", fixed: "3.0.0" }];
  assert.equal(inRanges("1.5.0", gap), false);
  assert.equal(inRanges("2.5.0", gap), true);
});
