/** Whether the state allows a command, and what exactly it will change. */
import { digestToken, maySee } from "./callers.ts";
import type { Command } from "./commands.ts";
import type { Effect } from "./effects.ts";
import type { Fleet } from "./fleet.ts";
import type { Planning } from "./planning.ts";
import { Refusal } from "./refusal.ts";

/** The effect of a command on the fleet, changing nothing yet. Throws a `Refusal`. */
export function decide(fleet: Fleet, command: Command, planning: Planning): Effect {
  if (command.day < fleet.day) {
    throw new Refusal("stale_time", `day ${command.day} is before day ${fleet.day}`);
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
    case "exploited":
      if (fleet.advisories.get(command.advisory_id)!.exploited_day !== null) {
        throw new Refusal("already_exploited", `advisory ${command.advisory_id} is flagged`);
      }
      return command;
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
      const deployment = fleet.deployments.get(command.deployment_id);
      if (!deployment || !maySee(by, deployment)) {
        throw new Refusal("not_found", "there is no such deployment");
      }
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
      return { ...command, upgrades: planning.choose(fleet, command.day, command.slots) };
  }
}
