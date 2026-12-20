/** The HTTP server: receives requests whole, and sends their replies. */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Service } from "../service/service.ts";
import { respond } from "./app.ts";
import type { Reply } from "./app.ts";
import { RequestQueue } from "./queue.ts";
import { receive } from "./request.ts";
import type { Request } from "./request.ts";

const FAILED: Reply = {
  status: 500,
  text: JSON.stringify({ error: { code: "internal_error", message: "the service failed" } }),
};

export function createHttpServer(service: Service): Server {
  const queue = new RequestQueue(() => service.atRest());
  const server = createServer((message, response) => {
    handle(service, queue, message, response).catch((error: unknown) => {
      console.error(`${message.method} ${message.url} was not answered:`, error);
      response.destroy();
    });
  });
  // Clients reuse connections. Closing an idle one early can meet a request already on its way.
  server.keepAliveTimeout = 120_000;
  return server;
}

async function handle(
  service: Service,
  queue: RequestQueue,
  message: IncomingMessage,
  response: ServerResponse,
) {
  let request: Request;
  try {
    request = await receive(message);
  } catch {
    console.log(`${message.method} ${message.url}: the client left before the request was complete`);
    return;
  }
  await queue.turn();
  let reply: Reply;
  try {
    reply = respond(service, request);
  } catch (error) {
    console.error(`${message.method} ${message.url} failed:`, error);
    reply = FAILED;
  }
  if (reply.text.length === 0) {
    response.writeHead(reply.status).end();
    return;
  }
  const bytes = typeof reply.text === "string" ? Buffer.from(reply.text) : reply.text;
  response.writeHead(reply.status, {
    "Content-Type": "application/json",
    "Content-Length": bytes.length,
    ...reply.headers,
  });
  response.end(bytes);
}
