/** Whether the state allows a command, and what exactly it will change. */
import { digestToken, maySee } from "./callers.ts";
import type { Caller } from "./callers.ts";
import type { Command } from "./commands.ts";
import type { Effect } from "./effects.ts";
import { LATEST_SCAN_DAYS } from "./fleet.ts";
import type { Fleet } from "./fleet.ts";
import type { Advisory, Deployment } from "./model.ts";
import type { Planning } from "./planning.ts";
import { Refusal } from "./refusal.ts";

/** The effect of a command on the fleet, changing nothing yet. Throws a `Refusal`. */
export function decide(fleet: Fleet, command: Command, planning: Planning): Effect {
  const earliest = command.type === "scan" ? earliestScanDay(fleet) : fleet.day;
  if (command.day < earliest) {
    throw new Refusal("stale_time", `day ${command.day} is before day ${earliest}`);
  }
  switch (command.type) {
    case "release":
      if (fleet.catalog.find(command.package, command.version)) {
        throw new Refusal("already_released", `${command.package} ${command.version} is released`);
      }
      return command;
    case "advisory":
      if (fleet.advisories.get(command.advisory_id)) {
        throw new Refusal("already_exists", `advisory ${command.advisory_id} is published`);
      }
      return command;
    case "exploited": {
      const { advisory_id, published_day, exploited_day } = inForce(fleet, command.advisory_id);
      if (exploited_day !== null) {
        throw new Refusal("already_exploited", `advisory ${advisory_id} is flagged`);
      }
      if (command.since < published_day) {
        const why = `advisory ${advisory_id} was published on day ${published_day}`;
        throw new Refusal("before_publication", why);
      }
      return command;
    }
    case "amendment":
    case "withdrawal":
      inForce(fleet, command.advisory_id);
      return command;
    case "acceptance": {
      const { by, ...effect } = command;
      const { deployment_id } = findFor(fleet, by, command.deployment_id);
      if (!fleet.exposures.find(deployment_id, command.advisory_id)) {
        throw new Refusal("not_exposed", `${deployment_id} has no open exposure to it`);
      }
      return effect;
    }
    case "scan":
      for (const one of command.packages) {
        if (!fleet.catalog.find(one.package, one.version)) {
          throw new Refusal("unknown_release", `${one.package} ${one.version} is not released`);
        }
      }
      return command;
    case "change":
      return command;
    case "yank": {
      const release = fleet.catalog.find(command.package, command.version);
      if (!release) {
        throw new Refusal("unknown_release", `${command.package} ${command.version} is not released`);
      }
      if (release.yanked) {
        throw new Refusal("already_yanked", `${command.package} ${release.version} is yanked`);
      }
      return command;
    }
    case "freeze": {
      const { by, ...effect } = command;
      findFor(fleet, by, command.deployment_id);
      return effect;
    }
    case "token": {
      const { caller, token, day } = command;
      if (caller.role === "team" && !fleet.teams.has(caller.team_id)) {
        throw new Refusal("not_found", `there is no team ${caller.team_id}`);
      }
      const digest = digestToken(token);
      if (fleet.callers.isTaken(digest)) {
        throw new Refusal("token_taken", "the token is or was in use");
      }
      return { type: "token", caller, digest, day };
    }
    case "plan":
      if (fleet.plans.has(command.day)) {
        throw new Refusal("already_planned", `day ${command.day} has a plan`);
      }
      return { ...command, groups: planning.choose(fleet, command.day, command.slots) };
  }
}

/** The first day a scan may have: late ones are taken for two weeks. */
function earliestScanDay(fleet: Fleet): number {
  return Math.max(fleet.day - LATEST_SCAN_DAYS, fleet.history.knownFrom);
}

/** An advisory that can still change. */
function inForce(fleet: Fleet, advisoryId: string): Advisory {
  const advisory = fleet.advisories.get(advisoryId)!;
  if (advisory.withdrawn_day !== null) {
    throw new Refusal("withdrawn", `advisory ${advisoryId} is withdrawn`);
  }
  return advisory;
}

/** The deployment that a body names, if the caller may know of it. */
function findFor(fleet: Fleet, caller: Caller, deploymentId: string): Deployment {
  const deployment = fleet.deployments.get(deploymentId);
  if (!deployment || !maySee(caller, deployment)) {
    throw new Refusal("not_found", "there is no such deployment");
  }
  return deployment;
}
