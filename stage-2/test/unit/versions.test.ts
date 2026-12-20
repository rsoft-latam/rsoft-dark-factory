import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, inRanges, parseVersion } from "../../src/versions/index.ts";
import type { Ecosystem } from "../../src/versions/index.ts";

/** Compares every pair of a list given oldest first, in which a line holds equal writings. */
function inOrder(ecosystem: Ecosystem, lines: string[][]): void {
  const placed = lines.flatMap((line, place) => line.map((text) => ({ text, place })));
  for (const a of placed) {
    for (const b of placed) {
      const found = Math.sign(compareVersions(ecosystem, a.text, b.text));
      assert.equal(found, Math.sign(a.place - b.place), `${ecosystem}: ${a.text} and ${b.text}`);
    }
  }
}

function refused(ecosystem: Ecosystem, texts: unknown[]): void {
  for (const text of texts) {
    assert.equal(parseVersion(ecosystem, text), null, `${ecosystem}: ${JSON.stringify(text)}`);
  }
}

const NEVER = ["", " ", "1.2.3\n", " 1.2.3", "1.2.3 ", "v1.2.3", "1..3", ".1.2", "-1.2.3", "١.2.3", 1, null,
  undefined, ["1.2.3"], {}];

test("plain", () => {
  inOrder("plain", [["0.0.0"], ["0.0.9"], ["0.0.10"], ["1.9.0"], ["1.10.0"], ["2.0.0"],
    ["10.0.0"], ["999999999.0.0"]]);
  refused("plain", [...NEVER, "1.2", "1.2.3.4", "01.2.3", "1.2.00", "1.2.1000000000", "1.2.3-a", "1.2.3+a"]);
});

test("wren orders pre-releases by identifier and ignores build metadata", () => {
  inOrder("wren", [
    ["1.3.9"],
    ["1.4.0--"],
    ["1.4.0--1"],
    ["1.4.0-01a"],
    ["1.4.0-Z"],
    ["1.4.0-alpha", "1.4.0-alpha+b.1"],
    ["1.4.0-alpha.beta"],
    ["1.4.0-alpha.beta-"],
    ["1.4.0-alpha.1"],
    ["1.4.0-alpha.1.x"],
    ["1.4.0-alpha.1.0"],
    ["1.4.0-alpha.2"],
    ["1.4.0-alpha.11"],
    ["1.4.0-alpha-"],
    ["1.4.0-alpha0"],
    ["1.4.0-rc"],
    ["1.4.0-rc.2", "1.4.0-rc.2+exp.7", "1.4.0-rc.2+007"],
    ["1.4.0-0", "1.4.0-0+0"],
    ["1.4.0-0.a"],
    ["1.4.0-999999999"],
    ["1.4.0", "1.4.0+exp.7", "1.4.0+-", "1.4.0+a-b"],
    ["1.4.1-a"],
    ["1.10.0"],
  ]);
  refused("wren", [...NEVER, "1.4", "1.4.0-", "1.4.0+", "1.4.0-a..b", "1.4.0-a.", "1.4.0-.a", "1.4.0-01",
    "1.4.0-a.00", "1.4.0-1234567890", "1.4.0-a_b", "1.4.0+a+b", "1.4.0+a..b", "01.4.0", "1.4.0-a~"]);
});

test("heron orders epoch, release and suffix, and takes a short release as followed by zeros", () => {
  inOrder("heron", [
    ["0", "0.0.0.0.0", "0!0"],
    ["1.9"],
    ["2.0.dev0", "2.dev0", "2.0.0.0.0.dev0"],
    ["2.0.dev3"],
    ["2.0a0"],
    ["2.0a9", "2a9"],
    ["2.0a10"],
    ["2.0b1"],
    ["2.0rc1", "2.0.0rc1", "0!2rc1"],
    ["2", "2.0", "2.0.0", "0!2.0"],
    ["2.0.post0"],
    ["2.0.post3", "2.post3"],
    ["2.0.0.0.1.dev0"],
    ["2.0.0.0.1"],
    ["2.0.1"],
    ["2.10"],
    ["1!0.3"],
    ["1!0.3.0.1", "1!0.3.0.1.0"],
    ["2!0.dev0"],
  ]);
  refused("heron", [...NEVER.filter((one) => one !== "1.2.3"), "1.2.3.4.5.6", "2.0rc", "2.0.rc1", "2.0post1",
    "2.0dev1", "2.0.post", "2.0a1.dev1", "2.0rc01", "02.0", "2.00", "!2.0", "01!2.0", "1!!2", "2.0c1", "2.0RC1",
    "2.0.", "2.0+x", "2.0-1", "1!", "1234567890"]);
});

test("crane orders runs: ~, end, letters, dot, plus; an empty digit run is 0", () => {
  inOrder("crane", [
    ["1~~"],
    ["1~", "1~0", "1~00"],
    ["1~1"],
    ["1~a"],
    ["1~.1"],
    ["1-~"],
    ["1-0~", "1-00~0"],
    ["1-0~1"],
    ["1", "01", "0:1", "1-0", "1-00", "001-0"],
    ["1-0A"],
    ["1-0.1"],
    ["1-1"],
    ["1-A"],
    ["1-a", "1-a0"],
    ["1-."],
    ["1-+"],
    ["1A"],
    ["1a", "1a0", "1a00-0"],
    ["1a0a"],
    ["1a1"],
    ["1a9"],
    ["1a10", "1a010"],
    ["1ab"],
    ["1a."],
    ["1a+"],
    ["1b"],
    ["1.", "1.0", "1.00", "1.-0"],
    ["1.0a", "1.0a0"],
    ["1.0.0"],
    ["1.0+1"],
    ["1.2-3"],
    ["1.2-10"],
    ["1.10"],
    ["1.10+dfsg.1"],
    ["1.a"],
    ["1.."],
    ["1+"],
    ["2"],
    ["999999999"],
    ["1:0"],
    ["2:0.9~rc1-1"],
    ["2:0.9"],
  ]);
  refused("crane", ["", "a1", ".1", "~1", "1:", ":1", "01:1", "1:a", "1-", "1-2-3", "1_2", "1 2", "1:2:3", "1!2",
    "1.1234567890", "1-1234567890", "1234567890", "1-a_b", "1\n", 5, null]);
});

test("a version is at most 64 characters long", () => {
  const longest = `1.0.0-${"a".repeat(58)}`;
  assert.notEqual(parseVersion("wren", longest), null);
  refused("wren", [`${longest}a`]);
  assert.notEqual(parseVersion("crane", `1${"a".repeat(63)}`), null);
  refused("crane", [`1${"a".repeat(64)}`]);
});

test("a range includes introduced and excludes fixed, however they are written", () => {
  const range = [{ introduced: "1.0", fixed: "2.0.0" }];
  assert.equal(inRanges("heron", "1", range), true);
  assert.equal(inRanges("heron", "2.0rc1", range), true);
  assert.equal(inRanges("heron", "2", range), false);
  assert.equal(inRanges("heron", "1.0.dev1", range), false);
  assert.equal(inRanges("heron", "7", [{ introduced: null, fixed: null }]), true);
  const gap = [{ introduced: null, fixed: "1.0.0" }, { introduced: "2.0.0", fixed: null }];
  assert.equal(inRanges("plain", "1.5.0", gap), false);
  assert.equal(inRanges("plain", "2.5.0", gap), true);
});
