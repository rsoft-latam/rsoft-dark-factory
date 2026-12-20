/** Takes a request through the checks of section 4, in their order, to its answer. */
import { refusalAnswer, shown } from "../domain/answers.ts";
import { Refusal } from "../domain/refusal.ts";
import { dashboard } from "../dashboard/index.ts";
import { identifyRequest } from "../domain/ledger.ts";
import type { Service } from "../service/service.ts";
import { readSetup } from "./bodies.ts";
import { invalid } from "./fields.ts";
import { parseJson } from "./request.ts";
import type { Request } from "./request.ts";
import { routes } from "./routes.ts";

export interface Reply {
  readonly status: number;
  /** JSON unless `headers` say otherwise, or empty. */
  readonly text: string | Buffer;
  readonly headers?: Readonly<Record<string, string>>;
}

const LONGEST_KEY = 200;

export function respond(service: Service, request: Request): Reply {
  try {
    return pageReply(request) ?? controlReply(service, request) ?? apiReply(service, request);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const { status, body } = refusalAnswer(error);
    return { status, text: JSON.stringify(shown(body)) };
  }
}

/** The files of the dashboard, which need no token. Node leaves the body out for HEAD. */
function pageReply({ method, path }: Request): Reply | null {
  const file = dashboard.get(`/${path?.join("/")}`);
  if (!file || (method !== "GET" && method !== "HEAD")) return null;
  return { status: 200, text: file.body, headers: { "Content-Type": file.type, ...file.headers } };
}

/** The endpoints without a token: health and the test ones. */
function controlReply(service: Service, { method, path, body }: Request): Reply | null {
  switch (`${method} /${path?.join("/")}`) {
    case "GET /health":
      return { status: 200, text: '{"status":"ok"}' };
    case "POST /_test/reset":
      service.reset(readSetup(parseJson(body)));
      return { status: 204, text: "" };
    case "GET /_test/export":
      return { status: 200, text: service.export() };
    case "POST /_test/import":
      service.import(parseJson(body));
      return { status: 204, text: "" };
    default:
      return null;
  }
}

function apiReply(service: Service, request: Request): Reply {
  const { path } = request;
  const onPath = routes.filter((route) => path !== null && matches(route.path, path));
  if (path === null || onPath.length === 0) throw new Refusal("not_found", "there is no such path");
  const route = onPath.find((one) => one.method === request.method);
  if (!route) throw new Refusal("method_not_allowed", `${request.method} is not possible here`);

  const caller = request.token === null ? undefined : service.fleet.callers.withToken(request.token);
  if (!caller) throw new Refusal("unauthenticated", "a known token is required");
  if (!route.roles.includes(caller.role)) {
    throw new Refusal("forbidden", `${caller.role} may not make this call`);
  }

  const id = path[1] ?? "";
  if (route.method === "GET") {
    const { status, body } = route.answer(service, caller, id, request.query);
    return { status, text: JSON.stringify(shown(body)) };
  }
  route.find?.(service, id);
  const json = parseJson(request.body);
  const command = route.read(json, id, caller);
  const key = readKey(request.key);
  const { status, body } = service.submit({
    caller, key, request: identifyRequest(path, json), command,
  });
  return { status, text: JSON.stringify(shown(body)) };
}

function matches(pattern: readonly string[], path: readonly string[]): boolean {
  return (
    pattern.length === path.length &&
    pattern.every((part, i) => part === "*" || part === path[i])
  );
}

function readKey(key: string | null): string {
  if (key === null || key === "" || [...key].length > LONGEST_KEY) {
    throw invalid(`Idempotency-Key must have 1 to ${LONGEST_KEY} characters`);
  }
  return key;
}
