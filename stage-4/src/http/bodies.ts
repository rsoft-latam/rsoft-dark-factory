/** The bodies of the requests that change state, read into commands. */
import type { Caller } from "../domain/callers.ts";
import type { Command } from "../domain/commands.ts";
import type { Requirement } from "../domain/model.ts";
import type { Service, Setup } from "../service/service.ts";
import { compareVersions, ecosystemOf, packageKey } from "../versions/index.ts";
import type { Ecosystem, PackageKey, Range } from "../versions/index.ts";
import {
  day, distinct, id, integer, invalid, list, object, packageName, packageOf, token, version,
} from "./fields.ts";

const MOST_REQUIREMENTS = 10;

export function readSetup(body: unknown): Setup {
  const fields = object(body, ["teams", "deployments", "feed_token", "scanner_token", "ops_token"]);
  const teams = list(fields["teams"], "teams", (one) => {
    const team = object(one, ["team_id", "token"]);
    return { team_id: id(team["team_id"], "team_id"), token: token(team["token"], "token") };
  });
  const teamIds = new Set(distinct(teams.map((one) => one.team_id), "team_id"));
  const deployments = list(fields["deployments"], "deployments", (one) => {
    const deployment = object(one, ["deployment_id", "team_id", "criticality", "windows"]);
    const team_id = id(deployment["team_id"], "team_id");
    if (!teamIds.has(team_id)) throw invalid(`there is no team ${team_id}`);
    return {
      deployment_id: id(deployment["deployment_id"], "deployment_id"),
      team_id,
      criticality: criticality(deployment["criticality"]),
      windows: windows(deployment["windows"]),
    };
  });
  distinct(deployments.map((one) => one.deployment_id), "deployment_id");
  const feed_token = token(fields["feed_token"], "feed_token");
  const scanner_token = token(fields["scanner_token"], "scanner_token");
  const ops_token = token(fields["ops_token"], "ops_token");
  distinct([...teams.map((one) => one.token), feed_token, scanner_token, ops_token], "tokens");
  return { teams, deployments, feed_token, scanner_token, ops_token };
}

export function readRelease(body: unknown): Command {
  const fields = object(body, ["package", "version", "day"], ["ecosystem", "requires"]);
  const named = packageVersion(fields);
  const requires = "requires" in fields ? requirements(fields["requires"], named.package) : [];
  return { type: "release", ...named, requires, day: day(fields) };
}

/** What a release requires: up to 10 other packages of its ecosystem, each once. */
function requirements(value: unknown, requiring: PackageKey): Requirement[] {
  const ecosystem = ecosystemOf(requiring);
  const requires = list(value, "requires", (one) => {
    const fields = object(one, ["package", "range"]);
    const key = packageKey(ecosystem, packageName(fields["package"]));
    return { package: key, range: range(fields["range"], ecosystem) };
  });
  if (requires.length > MOST_REQUIREMENTS) {
    throw invalid(`requires must hold at most ${MOST_REQUIREMENTS} requirements`);
  }
  distinct([requiring, ...requires.map((one) => one.package)], "the packages of requires");
  return requires;
}

export function readAdvisory(body: unknown): Command {
  const fields = object(
    body,
    ["advisory_id", "package", "ranges", "severity", "likelihood", "day"],
    ["ecosystem"],
  );
  const key = packageOf(fields);
  return {
    type: "advisory",
    advisory_id: id(fields["advisory_id"], "advisory_id"),
    package: key,
    ranges: ranges(fields["ranges"], ecosystemOf(key)),
    severity: severity(fields["severity"]),
    likelihood: integer(fields["likelihood"], "likelihood", 0, 1000),
    day: day(fields),
  };
}

export function readExploited(body: unknown, advisoryId: string): Command {
  const fields = object(body, ["day"], ["since"]);
  const today = day(fields);
  const since = "since" in fields ? integer(fields["since"], "since", 0, today) : today;
  return { type: "exploited", advisory_id: advisoryId, since, day: today };
}

export function readAmendment(body: unknown, advisoryId: string, service: Service): Command {
  const fields = object(body, ["day"], ["ranges", "severity"]);
  const key = service.fleet.advisories.get(advisoryId)!.package;
  const changed: { ranges?: readonly Range[]; severity?: number } = {};
  if ("ranges" in fields) changed.ranges = ranges(fields["ranges"], ecosystemOf(key));
  if ("severity" in fields) changed.severity = severity(fields["severity"]);
  if (Object.keys(changed).length === 0) throw invalid("ranges or severity is missing");
  return { type: "amendment", advisory_id: advisoryId, ...changed, day: day(fields) };
}

export function readWithdrawal(body: unknown, advisoryId: string): Command {
  return { type: "withdrawal", advisory_id: advisoryId, day: day(object(body, ["day"])) };
}

export function readAcceptance(body: unknown, caller: Caller): Command {
  const fields = object(body, ["deployment_id", "advisory_id", "until", "day"]);
  const today = day(fields);
  return {
    type: "acceptance",
    deployment_id: id(fields["deployment_id"], "deployment_id"),
    advisory_id: id(fields["advisory_id"], "advisory_id"),
    until: integer(fields["until"], "until", today),
    day: today,
    by: caller,
  };
}

export function readScan(body: unknown, deploymentId: string): Command {
  const fields = object(body, ["day", "packages"]);
  const packages = list(fields["packages"], "packages", (one) =>
    packageVersion(object(one, ["package", "version"], ["ecosystem"])),
  );
  distinct(packages.map((one) => one.package), "package");
  return { type: "scan", deployment_id: deploymentId, packages, day: day(fields) };
}

export function readChange(body: unknown, deploymentId: string): Command {
  const fields = object(body, ["day"], ["criticality", "windows"]);
  const changed: { criticality?: number; windows?: readonly number[] } = {};
  if ("criticality" in fields) changed.criticality = criticality(fields["criticality"]);
  if ("windows" in fields) changed.windows = windows(fields["windows"]);
  if (Object.keys(changed).length === 0) throw invalid("criticality or windows is missing");
  return { type: "change", deployment_id: deploymentId, ...changed, day: day(fields) };
}

export function readToken(body: unknown): Command {
  const fields = object(body, ["token", "day"], ["role", "team_id"]);
  return {
    type: "token",
    caller: renewedCaller(fields["role"], fields["team_id"], Object.keys(fields)),
    token: token(fields["token"], "token"),
    day: day(fields),
  };
}

export function readPlan(body: unknown): Command {
  const fields = object(body, ["day", "slots"]);
  return { type: "plan", slots: integer(fields["slots"], "slots", 0, 1000), day: day(fields) };
}

export function readYank(body: unknown): Command {
  const fields = object(body, ["package", "version", "day"], ["ecosystem"]);
  return { type: "yank", ...packageVersion(fields), day: day(fields) };
}

export function readFreeze(body: unknown, caller: Caller): Command {
  const fields = object(body, ["deployment_id", "from", "until", "day"]);
  const today = day(fields);
  const from = integer(fields["from"], "from", today);
  const until = integer(fields["until"], "until", from);
  const deployment_id = id(fields["deployment_id"], "deployment_id");
  return { type: "freeze", deployment_id, from, until, day: today, by: caller };
}

function renewedCaller(role: unknown, teamId: unknown, given: string[]): Caller {
  if (given.includes("role") === given.includes("team_id")) {
    throw invalid("exactly one of role and team_id must be given");
  }
  if (given.includes("team_id")) return { role: "team", team_id: id(teamId, "team_id") };
  if (role !== "feed" && role !== "scanner") throw invalid("role must be feed or scanner");
  return { role };
}

function packageVersion(fields: Readonly<Record<string, unknown>>) {
  const key = packageOf(fields);
  return { package: key, version: version(fields["version"], "version", ecosystemOf(key)) };
}

function severity(value: unknown): number {
  return integer(value, "severity", 0, 100);
}

function ranges(value: unknown, ecosystem: Ecosystem): Range[] {
  const read = list(value, "ranges", (one) => range(one, ecosystem));
  if (read.length < 1 || read.length > 10) throw invalid("ranges must hold 1 to 10 ranges");
  return read;
}

function range(value: unknown, ecosystem: Ecosystem): Range {
  const fields = object(value, ["introduced", "fixed"]);
  const introduced = versionOrNull(fields["introduced"], "introduced", ecosystem);
  const fixed = versionOrNull(fields["fixed"], "fixed", ecosystem);
  if (introduced !== null && fixed !== null) {
    if (compareVersions(ecosystem, introduced, fixed) >= 0) {
      throw invalid("introduced must be older than fixed");
    }
  }
  return { introduced, fixed };
}

function versionOrNull(value: unknown, name: string, ecosystem: Ecosystem): string | null {
  return value === null ? null : version(value, name, ecosystem);
}

function criticality(value: unknown): number {
  return integer(value, "criticality", 1, 5);
}

function windows(value: unknown): readonly number[] {
  const days = list(value, "windows", (one) => integer(one, "a window", 0, 6));
  if (days.length === 0) throw invalid("windows must not be empty");
  return distinct(days, "windows");
}
