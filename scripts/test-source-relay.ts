// The source relays' own test: requests pass through untouched, each one is
// counted under what it asked for, and SQD Network's queries are counted
// rather than only its worker lookups. Runs against local stand-ins for the
// services, so it needs no network.
//
//   node scripts/test-source-relay.ts

import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { sqdGatewayUrl, startHyperSyncRelay, startSqdRelay } from "../cases/lib/source-relay.ts";
import { withHypersyncUrl } from "../cases/lib/drivers/envio.ts";

const PORT = 19_990;
const origin = `http://127.0.0.1:${PORT}`;

/** Answers like the real services, echoing what it was sent. */
const service: Server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const seen = JSON.stringify({ method: req.method, url: req.url, auth: req.headers.authorization ?? null, body });
    if (req.url === "/net/42/worker") return res.end(`${origin}/worker-7/query/abc?x=1\n`);
    if (req.url === "/net/height" || req.url === "/height") return res.end("100");
    // Large enough to arrive in many chunks, as a HyperSync answer does.
    if (req.url === "/query/arrow-ipc") return res.end(seen + " ".repeat(5_000_000));
    res.end(seen);
  });
});
await new Promise<void>((resolve) => service.listen(PORT, resolve));

// ── HyperSync ──
const hypersync = await startHyperSyncRelay(origin);
const query = await fetch(`${hypersync.url}/query/arrow-ipc`, {
  method: "POST",
  headers: { authorization: "Bearer token-1" },
  body: "q",
});
const answer = await query.text();
assert.equal(answer.length - answer.trimEnd().length, 5_000_000, "a large answer arrives whole");
assert.deepEqual(JSON.parse(answer.trimEnd()), {
  method: "POST",
  url: "/query/arrow-ipc",
  auth: "Bearer token-1",
  body: "q",
});
assert.equal(await (await fetch(`${hypersync.url}/height`)).text(), "100");
assert.deepEqual(hypersync.requests(), { "HyperSync query": 1, "HyperSync height": 1 });
hypersync.reset();
assert.deepEqual(hypersync.requests(), {});
await hypersync.close();
console.log("✓ HyperSync: passed through with its token, counted by what it asked");

// ── SQD Network ──
const sqd = await startSqdRelay(`${origin}/net`);
const gateway = sqdGatewayUrl(sqd);
assert.equal(await (await fetch(`${gateway}/height`)).text(), "100");
const worker = await (await fetch(`${gateway}/42/worker`)).text();
assert.ok(worker.startsWith(`${sqd.url}/worker/`), `the worker is reached through the relay: ${worker}`);
const data = JSON.parse(await (await fetch(worker, { method: "POST", body: "range" })).text());
assert.deepEqual(data, { method: "POST", url: "/worker-7/query/abc?x=1", auth: null, body: "range" });
assert.deepEqual(sqd.requests(), {
  "SQD Network height": 1,
  "SQD Network worker lookup": 1,
  "SQD Network query": 1,
});
await sqd.close();
console.log("✓ SQD Network: worker queries are relayed and counted");

service.close();

// ── Pointing Envio at the relay ──
const config = readFileSync(new URL("../cases/usdc-account-balances/envio/config.yaml", import.meta.url), "utf8");
const relayed = withHypersyncUrl(config, "http://127.0.0.1:19879");
assert.ok(
  relayed.includes(
    "      for: ${ENVIO_RPC_FOR:-fallback}\n    hypersync_config:\n      url: http://127.0.0.1:19879\n    contracts:\n"
  ),
  relayed
);
assert.equal(relayed.replace("    hypersync_config:\n      url: http://127.0.0.1:19879\n", ""), config);
assert.throws(() => withHypersyncUrl(relayed, "http://x"), /exactly one chain/);
console.log("✓ Envio: the cost case's config gets its HyperSync URL beside its RPC block");
