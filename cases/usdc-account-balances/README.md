# Running Cost

What does it take to run? The [State Aggregation](../erc20-account-balances/README.md) logic again — transfers and approvals stored, balances and allowances aggregated — on USDC, with what each tool used to index the same 20,000 blocks measured as it does.

The cost is measured over a fixed range rather than over the speed windows. A window is a fixed time, so each tool gets as far as its speed takes it, and the state it holds at the end — what its memory is mostly made of — grows with that: a fast tool would show the memory of a far bigger job. A fixed range is the same job for every tool, so its figures are totals that compare directly.

USDC rather than rETH because the range has to load the tools: 20,000 blocks of USDC hold 175,830 events and 59,599 balances, where rETH has a few hundred holders that fit in memory within seconds.

## Benchmark Specification

- **Target Contract**: USDC (`0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`)
- **Events Indexed**: Transfer and Approval events
- **Block Range**: 18,600,000 to latest
- **Verification Range**: 18,600,000 to 18,619,999 — the cost range: indexed to completion within 30 minutes, measured, then checked against `expected.json`
- **Throughput Window**: 100 seconds, as in every case
- **Features**: `event decoding`, `storage write`, `storage update on conflict`

## Case Logic

For each **Transfer** event:

1. Upsert the sender account: create it with a zero balance if it does not exist, then subtract the transfer value. An account first seen as a sender therefore ends up negative, not zero.
2. Upsert the recipient account: create it with a zero balance if it does not exist, then add the transfer value.
3. Insert a transfer event record with the event id, amount, timestamp, sender, and recipient.

For each **Approval** event:

1. Upsert the allowance record keyed by (owner, spender): if it exists, update the amount; otherwise, create it with the approved value.
2. Insert an approval event record with the event id, amount, timestamp, owner, and spender.

## What is measured

Over the cost range, which every tool indexes to the end:

- **Time** — how long the range took, or "did not finish in 30 min", in which case nothing else is shown: part of the job would sit beside totals for all of it.
- **CPU** — CPU-seconds used by everything the tool runs, split into the tool and its database: every process the harness starts for it, moved into a cgroup of its own before it runs its first instruction, every container it starts, and the container its database runs in. Read from the kernel's counters, so nothing that lives between two samples escapes it.
- **Peak memory** — the largest working set over the run, sampled every half second: what the cgroup holds minus the file cache it could give back.
- **Requests to the data source** — every request the tool made, by what it asked for, through relays of the benchmark's on the way to the real services: each JSON-RPC method (a batch counted as the calls in it), HyperSync queries and height checks, SQD Network worker lookups and queries. The kinds are listed side by side and never added up: one HyperSync query can cover fifty thousand blocks where one RPC call covers one. Envio Subgraph's HyperSync queries are not counted, because that build takes no HyperSync URL to point at a relay; its row says so.

The speed windows reach the services directly, so the relays measure no rate.

[METHODOLOGY.md](../../METHODOLOGY.md#methodology) says how each is read and why. A figure that could not be measured is a dash or "database not measured" — a run on a machine without the cgroups or the `sudo` the meter needs — never a zero.

## Implementations

- **Envio** — [envio/](./envio/)
- **Ponder** — [ponder/](./ponder/)
- **Rindexer** — [rindexer/](./rindexer/)
- **Squid SDK** — [sqd/](./sqd/)
- **Subgraph** — [subgraph/](./subgraph/) (requires Docker)
- **SubQuery** — [subquery/](./subquery/) (requires Docker)

Each is the State Aggregation implementation with the contract changed and nothing else. Substreams is not here: its modules run on StreamingFast's servers, so what the machine running it uses says nothing about what it costs to run.

## Running the Benchmark

Requires Node 23.6+, Docker, a Rust toolchain (for the rindexer implementation), an [Envio](https://envio.dev) API token for the RPC endpoint and ground truth, and an [SQD](https://portal.sqd.dev) API key (`SQD_API_KEY`) for the Squid SDK run that reads from SQD Network.

```bash
ENVIO_API_TOKEN=your-token node cases/usdc-account-balances/run.ts
```

Each indexer indexes the cost range to completion — its cost is measured as it does, and its database is then checked against `expected.json` and measured — before re-running for the throughput window. Indexers too slow to finish the range within that window skip it and report their rate from the range run.

The range run is capped at thirty minutes. An indexer that has not finished by then is stopped there and verified on what it did index, so its row carries a rate and a note naming the share of the data it is missing, and its cost row says it did not finish.

Measuring CPU and memory needs cgroups the harness may create — root, or `sudo` without a password, as GitHub's runners have. Without them the case still runs and verifies, and its cost table shows dashes.

Run a specific indexer:

```bash
ENVIO_API_TOKEN=your-token node cases/usdc-account-balances/run.ts envio ponder subquery
```

### Ground truth

`expected.json` holds a row count and a checksum per entity. Regenerate it after changing the range, the contract, or the case logic:

```bash
ENVIO_API_TOKEN=your-token node scripts/generate-expected.ts usdc-account-balances
```

## Implementation Notes

Progress and correctness are both read straight from each indexer's PostgreSQL database, never through its GraphQL API. Two reasons: an indexer serving queries alongside its indexing is doing work the benchmark does not measure but does pay for, and every API models the same data differently enough that the polling code was becoming a per-indexer dialect. So none of the GraphQL servers is started — `squid-graphql-server` is not launched, rindexer is started with indexing only (`start indexer` for a no-code project, `--indexer` for a rust one), and SubQuery's `graphql-engine` container is gone from its compose file. Ponder and Graph Node are the exceptions: `ponder start` and `gnd dev` both always serve an API, so each is bound to port `19876` and otherwise ignored.

The tables backing each entity are found by introspection against the `tableCandidates` in `case.config.ts` — the same resolution the verification layer uses — so a case names its entities once instead of once per indexer.

### Envio

Runs natively via `envio start -r`, which resets the database on each start. Hasura is disabled (`ENVIO_HASURA=false`) since the benchmark reads PostgreSQL directly. The timer starts when the process launches; Envio's internal init is fast enough not to materially affect the measurement.

For the cost range, the HyperSync rows are pointed at the benchmark's counting relay: the driver writes `config.relay.yaml`, which is `config.yaml` with the chain's `hypersync_config.url` set. It is a file of its own because envio refuses `hypersync_config` beside an RPC that serves the sync, as the `envio-rpc` variant's does.

The `envio-rpc` variant forces RPC mode for historical sync (`ENVIO_RPC_FOR=sync`) instead of HyperSync. The `envio-clickhouse` variant reads HyperSync, as `envio` does, and keeps every entity in ClickHouse instead of Postgres. The driver leaves `config.yaml` as it is and writes `config.clickhouse.yaml` from it with `storage: {clickhouse: {default: true}}` added. The entities are verified and measured in ClickHouse; Postgres holds only HyperIndex's own progress, which is where the snapshot reads it from.

### Ponder

Runs natively via `ponder start` — the production command, which builds once and ignores file changes — backed by a Postgres container. It rejects the dev-only `--disable-ui` flag and requires an explicit `--schema`, so the invocation differs from `ponder dev`. `--port` binds the API server it insists on running to the benchmark port. The two account upserts in the Transfer handler must remain sequential so a self-transfer nets to zero rather than losing one of the two writes.

### Rindexer

A `no-code` project: the aggregation is declared in `rindexer.yaml` as table operations — credit the recipient, debit the sender, set the allowance. See [rindexer/README.md](./rindexer/README.md).

### Squid SDK

Runs the processor as a native Node.js process against a Docker Postgres instance. The handler batches all events in memory per block range, then flushes accounts, allowances, transfer events, and approval events concurrently via `Promise.all`.

The `sqd` variant ingests from the SQD Network gateway (`v2.archive.subsquid.io`), which requires an API key as of 19 May 2026. Set `SQD_API_KEY` (from [portal.sqd.dev](https://portal.sqd.dev)); without it the processor fails with `CREDENTIALS_INVALID` and indexes nothing.

The `sqd-rpc` variant runs the same project with the gateway left off (`SQD_SOURCE=rpc`), so it ingests from the RPC endpoint alone — the regime SQD documents for chains SQD Network does not cover. It needs no API key. Each variant configures only its own source: the `sqd` run is given no RPC endpoint at all, since a processor holding both falls back to RPC near the head and its row would then be measuring a mixture of the two.

### Subgraph

Runs Graph Node natively via `gnd dev` — the single-binary distribution of
graph-node — backed by a Postgres container. `gnd` builds and deploys the
subgraph itself on startup, so there is no separate `graph create` /
`graph deploy` step to keep out of the measured window, and no IPFS or Docker
Compose stack to stand up. The binary is pinned to a Graph Node release tag in
[`cases/lib/drivers/subgraph.ts`](../lib/drivers/subgraph.ts).

- **`subgraph.yaml` is generated**: the manifest is rendered from
  `subgraph.template.yaml` before codegen, with `startBlock`/`endBlock` baked in
  for the phase being run.
- **Postgres locale**: Graph Node requires a `UTF8` / `C` database, so the
  container is started with `POSTGRES_INITDB_ARGS=-E UTF8 --locale=C`.
- **Logging**: `gnd` defaults to debug logging, which writes a line per trigger.
  The driver sets `GRAPH_LOG=info`, the production default.
- **Entity storage**: transfer and approval events are declared
  `@entity(immutable: true)`; accounts and allowances are updated in place and
  stay mutable, which is what makes this case a read-after-write test. Mutable
  entity tables keep every superseded version in a `block_range` column, so
  verification restricts them to the current version — the retained history
  still counts toward the reported storage, which is the honest way to report
  what keeping it costs.
- **Write batching**: Graph Node buffers entity writes and flushes them in
  batches, so both the tables and `subgraphs.head` stay at zero for the first
  minute or two of a run and then jump. Progress is therefore stepped rather
  than continuous, and the measured time can run up to one poll interval past
  the actual finish — which overstates the time rather than flattering it. Both
  scenarios take longer than the throughput window, so the published rate comes
  from the verification range, where the batching is fully accounted for.
- **Progress**: read from `subgraphs.head`, Graph Node's own record of where the
  deployment has got to — the same position its status API serves. It keeps
  advancing through ranges that produced no events, which a row count cannot.
- **IPFS**: `gnd` connects to `https://api.thegraph.com/ipfs` at startup even
  though everything it deploys is local, so the run needs outbound network
  access to that host.

### SubQuery

Runs entirely via Docker Compose (postgres + subquery-node). This has the heaviest startup overhead:

- **Docker/DB pre-initialization**: Postgres is started and health-checked _before_ the benchmark timer begins. Image pulls also happen beforehand. This is not counted toward the benchmark duration.
- **Startup cost**: `subquery-node` takes ~25s to boot inside Docker. SubQuery is too slow to finish the verification range within the throughput window, so its rate comes from that range, where boot time is a small and honestly counted fraction of a multi-minute run.
- **`project.ts` env vars**: `ETHEREUM_RPC_URL` and `SUBQUERY_END_BLOCK` are baked into `project.yaml` at codegen/build time, so the benchmark passes both during `codegen` and `build`. A missing end block throws rather than defaulting, since an unbounded run would never complete the verification phase.
- **Dictionary errors**: The SubQuery node logs `dictionary-v1` warnings (backend error 1601). This is a known issue with the default dictionary endpoint and doesn't prevent indexing, but may slow it down slightly as the node falls back to direct RPC fetching.
