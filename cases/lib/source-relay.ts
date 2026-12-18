// Relays that count what a tool asks of its data source, for the sources that
// are not JSON-RPC: HyperSync and SQD Network. ./rpc-mock.ts counts RPC calls
// by method; these count requests by what they ask for, so a tool's row can
// list every request it made to index the cost range.
//
// Each relay passes requests and responses through untouched (headers, the API
// token among them, and compressed bodies as they are), streaming the response
// so a large HyperSync answer is not held in memory here. The one exception is
// SQD Network's worker lookup, below.

import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { Agent as HttpAgent } from "node:http";

export interface SourceRelay {
  /** What the tool is pointed at instead of the source. */
  url: string;
  /** Requests since the last reset, by what they asked for. */
  requests(): Record<string, number>;
  /** Zero the counts, so each phase reports its own. */
  reset(): void;
  close(): Promise<void>;
}

/** Where one incoming request goes, and what it is counted as. */
interface Route {
  target: URL;
  label: string;
  /** Rewrite a small text response before it is returned. */
  rewrite?: (body: string) => string;
}

/** Port HyperSync's relay listens on; the RPC relay has 19878. */
const HYPERSYNC_RELAY_PORT = 19_879;
const SQD_RELAY_PORT = 19_880;

const HOP_BY_HOP = new Set(["host", "connection", "keep-alive", "transfer-encoding", "upgrade"]);

async function startRelay(
  port: number,
  route: (method: string, path: string, relayUrl: string) => Route | null
): Promise<SourceRelay> {
  const relayUrl = `http://127.0.0.1:${port}`;
  // Keep-alive upstream, as in rpc-mock.ts: a TLS handshake per request would
  // be this relay's cost, measured as the source's.
  const httpsAgent = new Agent({ keepAlive: true, maxSockets: 256 });
  const httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 256 });
  let counts: Record<string, number> = {};

  function fail(res: ServerResponse, status: number, message: string) {
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { "content-type": "text/plain" }).end(message);
  }

  const server = createServer((req, res) => {
    const where = route(req.method ?? "GET", req.url ?? "/", relayUrl);
    if (!where) return fail(res, 404, `the benchmark's relay does not serve ${req.url}`);
    counts[where.label] = (counts[where.label] ?? 0) + 1;

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value;
    }
    const secure = where.target.protocol === "https:";
    const upstream = (secure ? httpsRequest : httpRequest)(
      where.target,
      { method: req.method, headers, agent: secure ? httpsAgent : httpAgent },
      (answer: IncomingMessage) => {
        const answerHeaders = { ...answer.headers };
        delete answerHeaders.connection;
        delete answerHeaders["transfer-encoding"];
        if (!where.rewrite) {
          res.writeHead(answer.statusCode ?? 502, answerHeaders);
          answer.pipe(res);
          return;
        }
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("error", () => res.destroy());
        answer.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const ok = (answer.statusCode ?? 502) < 300;
          const body = ok ? where.rewrite!(raw) : raw;
          delete answerHeaders["content-length"];
          res.writeHead(answer.statusCode ?? 502, answerHeaders).end(body);
        });
      }
    );
    upstream.on("error", (err) => fail(res, 502, String(err.message)));
    req.pipe(upstream);
  });

  // Tools hold their connections open; see rpc-mock.ts.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  // Every interface, for the same reason as rpc-mock.ts: SubQuery runs in a
  // container, though no tool here reaches these relays from one today.
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });

  return {
    url: relayUrl,
    requests: () => ({ ...counts }),
    reset() {
      counts = {};
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
        httpsAgent.destroy();
        httpAgent.destroy();
      }),
  };
}

/** A path with its query string dropped. */
function pathOf(path: string): string {
  return path.split("?")[0];
}

/**
 * HyperSync, for a tool configured with a HyperSync URL. A query is counted
 * as one request whatever range it covers: HyperSync answers a query with as
 * many blocks as fit, so the count is how many round trips the tool needed.
 */
export function startHyperSyncRelay(upstream: string): Promise<SourceRelay> {
  const base = new URL(upstream);
  return startRelay(HYPERSYNC_RELAY_PORT, (method, path) => {
    const bare = pathOf(path);
    const label = bare.startsWith("/query")
      ? "HyperSync query"
      : bare.startsWith("/height")
        ? "HyperSync height"
        : bare === "/chain_id"
          ? "HyperSync chain id"
          : `HyperSync ${method} ${bare}`;
    return { target: new URL(path, base), label };
  });
}

/**
 * SQD Network, for a Squid processor whose gateway is this relay. The gateway
 * only routes: asked for a block, it names the worker that holds it, and the
 * processor then sends its query to that worker directly. So the worker's
 * address is rewritten to one on this relay, which forwards the query there,
 * and every query is counted rather than only the lookups.
 */
export function startSqdRelay(gateway: string): Promise<SourceRelay> {
  const base = gateway.endsWith("/") ? gateway : `${gateway}/`;
  return startRelay(SQD_RELAY_PORT, (method, path, relayUrl) => {
    const bare = pathOf(path);
    if (bare.startsWith("/worker/")) {
      return {
        target: new URL(decodeURIComponent(bare.slice("/worker/".length))),
        label: "SQD Network query",
      };
    }
    if (!bare.startsWith("/gateway/")) return null;
    const rest = path.slice("/gateway/".length);
    if (/^\d+\/worker$/.test(pathOf(rest))) {
      return {
        target: new URL(rest, base),
        label: "SQD Network worker lookup",
        rewrite: (worker) => `${relayUrl}/worker/${encodeURIComponent(worker.trim())}`,
      };
    }
    return {
      target: new URL(rest, base),
      label: pathOf(rest) === "height" ? "SQD Network height" : `SQD Network ${method} /${pathOf(rest)}`,
    };
  });
}

/** The gateway URL a Squid processor is given to reach SQD Network through a relay. */
export function sqdGatewayUrl(relay: SourceRelay): string {
  return `${relay.url}/gateway`;
}
