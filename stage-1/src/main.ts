/** Starts the service: `PORT`, `DATA_DIR` and `PLANNER` come from the environment. */
import { createHttpServer } from "./http/server.ts";
import { Planning } from "./domain/planning.ts";
import { plan, quickPlan } from "./planner/index.ts";
import { startingPlan } from "./planner/starting.ts";
import { Service } from "./service/service.ts";
import { warmUp } from "./service/warm-up.ts";
import { Journal } from "./storage/journal.ts";

const port = Number(process.env["PORT"] ?? 8080);
const folder = process.env["DATA_DIR"] ?? "data";
const planning =
  process.env["PLANNER"] === "starting" ? new Planning(startingPlan) : new Planning(plan, quickPlan);

const WARM_UP_MS = 1_500;

const service = new Service(new Journal(folder), planning);
warmUp([startingPlan, plan, quickPlan], WARM_UP_MS);
const server = createHttpServer(service);
server.listen(port, () => console.log(`listening on port ${port}, data in ${folder}`));

// Every answered request is in the journal already, so there is nothing to finish first.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
