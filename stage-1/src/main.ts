/** Starts the service: `PORT`, `DATA_DIR` and `PLANNER` come from the environment. */
import { createHttpServer } from "./http/server.ts";
import { plan } from "./planner/index.ts";
import { startingPlan } from "./planner/starting.ts";
import { Service } from "./service/service.ts";
import { Journal } from "./storage/journal.ts";

const port = Number(process.env["PORT"] ?? 8080);
const folder = process.env["DATA_DIR"] ?? "data";
const planner = process.env["PLANNER"] === "starting" ? startingPlan : plan;

const service = new Service(new Journal(folder), planner);
const server = createHttpServer(service);
server.listen(port, () => console.log(`listening on port ${port}, data in ${folder}`));

// Every answered request is in the journal already, so there is nothing to finish first.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
