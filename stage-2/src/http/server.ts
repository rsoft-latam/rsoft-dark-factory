/** The HTTP server: receives requests whole, and sends their replies. */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Service } from "../service/service.ts";
import { respond } from "./app.ts";
import { encode } from "./compress.ts";
import type { Reply } from "./app.ts";
import { RequestQueue } from "./queue.ts";
import { receive } from "./request.ts";

const FAILED: Reply = {
  status: 500,
  text: JSON.stringify({ error: { code: "internal_error", message: "the service failed" } }),
};

export function createHttpServer(service: Service): Server {
  const queue = new RequestQueue(() => service.atRest());
  const server = createServer((message, response) => {
    handle(service, queue, message, response).catch((error: unknown) => {
      console.error("connection lost:", error);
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
  const request = await receive(message);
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
  const plain = typeof reply.text === "string" ? Buffer.from(reply.text) : reply.text;
  const { bytes, headers } = encode(plain, message.headers);
  response.writeHead(reply.status, {
    "Content-Type": "application/json",
    "Content-Length": bytes.length,
    ...headers,
    ...reply.headers,
  });
  response.end(bytes);
}
