// A small HTTP client for the contract suite.
//
// It uses node:http, not fetch: fetch normalises "." and ".." in a path, and both are valid ids.
import assert from 'node:assert/strict';
import http from 'node:http';

export const BASE_URL = process.env.BASE_URL ?? '';
const base = new URL(BASE_URL || 'http://127.0.0.1:1');
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  // Parsed body; undefined when the body is not JSON.
  json: any;
}

export interface Options {
  token?: string | null;
  /** Idempotency-Key. Left out: a new one for every request. null: no header. */
  key?: string | null;
  /** Sent as it is instead of the JSON of the body. */
  raw?: string;
  headers?: Record<string, string>;
}

export function send(method: string, path: string, body: unknown, options: Options = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token != null) headers['authorization'] = `Bearer ${options.token}`;
  if (options.key != null) headers['idempotency-key'] = options.key;
  const text = options.raw ?? (body === undefined ? undefined : JSON.stringify(body));
  if (text !== undefined) {
    headers['content-type'] ??= 'application/json';
    headers['content-length'] = String(Buffer.byteLength(text));
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: base.hostname, port: base.port || 80, method, path, headers, agent, timeout: 15_000 },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const received = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = JSON.parse(received);
          } catch {
            json = undefined;
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text: received, json });
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error(`no answer in 15 s: ${method} ${path}`)));
    request.on('error', reject);
    request.end(text);
  });
}

let keys = 0;
export const newKey = (): string => `key-${process.pid}-${++keys}`;

export const TOKENS = { feed: 'tok-feed', scanner: 'tok-scanner', ops: 'tok-ops', t1: 'tok-t1', t2: 'tok-t2' };

export const get = (path: string, token: string | null = TOKENS.ops): Promise<Reply> =>
  send('GET', path, undefined, { token });

export const post = (path: string, body: unknown, options: Options = {}): Promise<Reply> =>
  send('POST', path, body, { key: newKey(), ...options });

// ---- the world every test starts from ------------------------------------------------------

export interface DeploymentSeed {
  deployment_id: string;
  team_id: string;
  criticality: number;
  windows: number[];
}

export interface ResetBody {
  teams: { team_id: string; token: string }[];
  deployments: DeploymentSeed[];
  feed_token: string;
  scanner_token: string;
  ops_token: string;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** Two teams; d1 and d2 belong to t1, d3 to t2. */
export function world(overrides: Partial<ResetBody> = {}): ResetBody {
  return {
    teams: [
      { team_id: 't1', token: TOKENS.t1 },
      { team_id: 't2', token: TOKENS.t2 },
    ],
    deployments: [
      { deployment_id: 'd1', team_id: 't1', criticality: 3, windows: [0, 3] },
      { deployment_id: 'd2', team_id: 't1', criticality: 1, windows: EVERY_DAY },
      { deployment_id: 'd3', team_id: 't2', criticality: 5, windows: EVERY_DAY },
    ],
    feed_token: TOKENS.feed,
    scanner_token: TOKENS.scanner,
    ops_token: TOKENS.ops,
    ...overrides,
  };
}

export async function reset(overrides: Partial<ResetBody> = {}): Promise<void> {
  const reply = await send('POST', '/_test/reset', world(overrides));
  assert.equal(reply.status, 204, `reset answered ${reply.status} ${reply.text}`);
}

// ---- requests that must succeed ------------------------------------------------------------

export function ok(reply: Reply, status: number): Reply {
  assert.equal(reply.status, status, `expected ${status}, got ${reply.status} ${reply.text}`);
  return reply;
}

export const release = async (pkg: string, version: string, day = 0): Promise<Reply> =>
  ok(await post('/releases', { package: pkg, version, day }, { token: TOKENS.feed }), 201);

export interface RangeBody {
  introduced: string | null;
  fixed: string | null;
}

export const advisoryBody = (id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  advisory_id: id,
  package: 'libz',
  ranges: [{ introduced: '1.0.0', fixed: '1.2.0' }],
  severity: 75,
  likelihood: 120,
  day: 0,
  ...more,
});

export const advise = async (id: string, more: Record<string, unknown> = {}): Promise<Reply> =>
  ok(await post('/advisories', advisoryBody(id, more), { token: TOKENS.feed }), 201);

export const exploit = async (id: string, day: number): Promise<Reply> =>
  ok(await post(`/advisories/${encodeURIComponent(id)}/exploited`, { day }, { token: TOKENS.feed }), 200);

/** packages: {"libz": "1.0.0"} */
export const scanBody = (day: number, packages: Record<string, string>): Record<string, unknown> => ({
  day,
  packages: Object.entries(packages).map(([name, version]) => ({ package: name, version })),
});

export const scan = async (id: string, day: number, packages: Record<string, string>): Promise<Reply> =>
  ok(
    await post(`/deployments/${encodeURIComponent(id)}/scans`, scanBody(day, packages), { token: TOKENS.scanner }),
    200,
  );

export const change = async (id: string, body: Record<string, unknown>): Promise<Reply> =>
  ok(await post(`/deployments/${encodeURIComponent(id)}/changes`, body, { token: TOKENS.ops }), 200);

export const plan = async (day: number, slots: number): Promise<{ deployment_id: string; ecosystem: string; package: string; version: string }[]> =>
  ok(await post('/plans', { day, slots }, { token: TOKENS.ops }), 201).json.plan.upgrades;

export const exposures = async (query = '', token: string = TOKENS.ops) =>
  ok(await get(`/exposures${query}`, token), 200).json.exposures;

export const summary = async () => ok(await get('/summary'), 200).json;

/** Raises the highest accepted day without touching any deployment in use. */
let filler = 0;
export const moveTo = (day: number): Promise<Reply> => release('zz-filler', `0.0.${++filler}`, day);

// ---- refusals ------------------------------------------------------------------------------

export function refused(reply: Reply, status: number, code: string, about = ''): void {
  const seen = `${about}: expected ${status} ${code}, got ${reply.status} ${reply.text}`;
  assert.equal(reply.status, status, seen);
  assert.ok(reply.json && typeof reply.json === 'object', seen);
  assert.deepEqual(Object.keys(reply.json), ['error'], seen);
  assert.equal(reply.json.error.code, code, seen);
  assert.equal(typeof reply.json.error.message, 'string', seen);
}

export const invalid = (reply: Reply, about = ''): void => refused(reply, 422, 'validation_failed', about);
