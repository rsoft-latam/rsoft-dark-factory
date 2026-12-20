/** The bodies of the requests that change state, read into commands. */
import type { Caller } from "../domain/callers.ts";
import type { Command } from "../domain/commands.ts";
import type { Setup } from "../service/service.ts";
import { compareVersions } from "../version.ts";
import type { Range } from "../version.ts";
import {
  day, distinct, id, integer, invalid, list, object, packageName, token, version,
} from "./fields.ts";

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
  const fields = object(body, ["package", "version", "day"]);
  return { type: "release", ...packageVersion(fields), day: day(fields) };
}

export function readAdvisory(body: unknown): Command {
  const fields = object(body, [
    "advisory_id", "package", "ranges", "severity", "likelihood", "day",
  ]);
  const ranges = list(fields["ranges"], "ranges", range);
  if (ranges.length < 1 || ranges.length > 10) throw invalid("ranges must hold 1 to 10 ranges");
  return {
    type: "advisory",
    advisory_id: id(fields["advisory_id"], "advisory_id"),
    package: packageName(fields["package"]),
    ranges,
    severity: integer(fields["severity"], "severity", 0, 100),
    likelihood: integer(fields["likelihood"], "likelihood", 0, 1000),
    day: day(fields),
  };
}

export function readExploited(body: unknown, advisoryId: string): Command {
  return { type: "exploited", advisory_id: advisoryId, day: day(object(body, ["day"])) };
}

export function readScan(body: unknown, deploymentId: string): Command {
  const fields = object(body, ["day", "packages"]);
  const packages = list(fields["packages"], "packages", (one) =>
    packageVersion(object(one, ["package", "version"])),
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

function renewedCaller(role: unknown, teamId: unknown, given: string[]): Caller {
  if (given.includes("role") === given.includes("team_id")) {
    throw invalid("exactly one of role and team_id must be given");
  }
  if (given.includes("team_id")) return { role: "team", team_id: id(teamId, "team_id") };
  if (role !== "feed" && role !== "scanner") throw invalid("role must be feed or scanner");
  return { role };
}

function packageVersion(fields: Readonly<Record<string, unknown>>) {
  return {
    package: packageName(fields["package"]),
    version: version(fields["version"], "version"),
  };
}

function range(value: unknown): Range {
  const fields = object(value, ["introduced", "fixed"]);
  const introduced = versionOrNull(fields["introduced"], "introduced");
  const fixed = versionOrNull(fields["fixed"], "fixed");
  if (introduced !== null && fixed !== null && compareVersions(introduced, fixed) >= 0) {
    throw invalid("introduced must be older than fixed");
  }
  return { introduced, fixed };
}

function versionOrNull(value: unknown, name: string): string | null {
  return value === null ? null : version(value, name);
}

function criticality(value: unknown): number {
  return integer(value, "criticality", 1, 5);
}

function windows(value: unknown): readonly number[] {
  const days = list(value, "windows", (one) => integer(one, "a window", 0, 6));
  if (days.length === 0) throw invalid("windows must not be empty");
  return distinct(days, "windows");
}
