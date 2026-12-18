# Methodology

Each scenario runs twice. Once over a fixed block range, to check the indexer's data against ground truth and measure it on disk. Once as a timed window, to measure how fast it goes. Everything runs in GitHub CI on `ubuntu-latest`, one job per tool per source, each started the way that tool's own documentation recommends for production.

What the result table columns mean:

**events/s, blocks/s** — measured over a 100-second window that stops short of the chain head, so it is backfill speed rather than head tracking. The published figure is the median of three runs of the whole job, in rounds half an hour apart, each with one window: the rows that swing are the ones reading a remote endpoint, and samples that far apart do not share its slow minutes, where two windows back to back would. A run that takes a single sample, such as a pull request's, runs the window twice and reports the better rate instead. A row that moved more than 2x from its last published value, whose runs disagree on where it moved to, is measured a fourth time before it is published; if it still disagrees, the median is published and the range is reported with that run. A push that changed the tool itself is exempt, since it is expected to move. A tool too slow to get through the fixed range in that time reports the rate it managed there instead.

**data** — ✅ every row matches ground truth, ❌ it does not, ❓ only part of the range got indexed, or the check could not run. Ground truth is built by replaying each scenario's documented logic over [HyperSync](https://docs.envio.dev/docs/HyperSync/overview) logs. Anything but ✅ carries a numbered note under the table.

A scenario whose logic cannot be replayed from raw chain data takes its ground truth from a snapshot of its reference implementation instead. Solana's is one: an instruction carries positional accounts and a Borsh payload, and which token a plain `transfer` moved is only knowable by joining the transaction's balances, so writing that a second time in the harness would leave two answers to keep in step rather than one to check against. `expected.json` is then a committed snapshot, and the reference indexer's own row is a regression check — it passes the day the snapshot is taken and fails afterwards if its output changes. Every other indexer is still checked against a reference it had no part in, and the scenario's page says which implementation the snapshot came from.

**storage** — the scenario's own tables and indexes, excluding each tool's internal bookkeeping. A `~` means the tool covered part of the range and the figure is scaled up from what it did index.

**source** — where the tool reads chain data. A tool is benchmarked once per source it supports, so a fast tool on a slow source is not mistaken for a slow tool. The Envio Indexer reads [HyperSync](https://docs.envio.dev/docs/HyperSync/overview) or RPC, the [Squid SDK](https://sqd.dev/sdk/) reads [SQD Network](https://docs.sqd.dev/en/network/overview) or RPC; tools without their own pipeline read RPC only. Every RPC row is the same endpoint, [Envio HyperRPC](https://docs.envio.dev/docs/HyperRPC/overview-hyperrpc).

**Envio Subgraph** is not a separate implementation. It runs the scenario's existing `subgraph/` directory — the same manifest, schema, ABIs and AssemblyScript mappings Graph Node indexes — on [HyperIndex](https://envio.dev), with nothing added to that directory. The two rows are therefore a like-for-like reading of one subgraph on two indexers, rather than two ports of the same idea. Like the Envio Indexer it is benchmarked once per source it supports, HyperSync and RPC. It runs a released envio from npm, pinned in `cases/lib/envio-subgraph`, the same way Graph Node runs a released binary.

**Envio Indexer (ClickHouse)** is the scenario's own `envio/` project, unchanged, with every entity kept in [ClickHouse](https://clickhouse.com) instead of Postgres — `storage: {clickhouse: {default: true}}`, which HyperIndex supports from 3.15. The driver writes a copy of the project's config with that added, and starts the ClickHouse server `envio dev` uses, so the row differs from the HyperSync one in where the entities are written and nothing else. Postgres still holds HyperIndex's own progress, which is bookkeeping and not counted. The data is checked with the same checksum, computed in ClickHouse. HyperIndex keeps a ClickHouse entity as a view over its change history, so storage is that history table's compressed size on disk. It is benchmarked on HyperSync only.

**contract calls** — a scenario whose handlers read contract state does not read it from a real node. The benchmark answers those calls itself, at a fixed latency, from the call's own arguments, so every tool waits exactly as long for exactly the same answers. Nothing limits how many it will answer at once, which leaves how many an indexer has outstanding the one thing the scenario measures. Any other call is refused rather than answered, and the answers appear in no log, so a matching checksum is proof the calls were really made.

**running cost** — one scenario, [Running Cost](./cases/usdc-account-balances/README.md), measures what each tool used to index its verification range, and publishes that in place of a speed table, fastest first: the run is the case's only one, and its time is its speed figure. The range is the cost range: 20,000 blocks of USDC, 175,830 events, which every tool is given thirty minutes to finish. It is a fixed amount of work rather than a fixed time, because a window lets each tool get as far as its speed takes it, and the state it then holds, which is most of its memory, grows with that. Over the same blocks, every figure is a total for the same job:

- *data* — whether what the tool wrote over the range matches the expected data, as in every table.
- *time* — how long the range took. A tool that did not finish within the thirty minutes shows "over 30 min" and nothing else, since part of the job would sit beside totals for all of it.
- *CPU, s* — CPU-seconds used by everything the tool runs, in two columns: the indexer and its database. The tool is every process the harness starts for it, moved into a cgroup of its own before it runs its first instruction, and every container it starts; its database is the container it writes to. Read from the kernel's cgroup counters, so each CPU-second is counted once, whichever process used it and however briefly it lived.
- *peak memory* — the largest working set seen over the run, sampled every half second: what the cgroup holds minus the file cache it could give back (`inactive_file`), the figure Docker and Kubernetes report and the one an out-of-memory kill goes by. In two columns, like CPU.
- *requests to the source* — every request the tool made, one kind per line with its count first, through relays of the benchmark's that count them on the way to the real services: each JSON-RPC method, a batch counted as the calls in it; HyperSync queries and height checks; SQD Network worker lookups and queries. The kinds are listed side by side and never added up, since one HyperSync query can cover fifty thousand blocks where one RPC call covers one. Envio Subgraph's HyperSync queries go uncounted, because that build takes no HyperSync URL to point at a relay, and a note under the table says so. Requests are reported, not priced: what one costs depends on the provider, and pricing them by one provider's list would pick the winner by picking the list.

The relays add a hop on the same machine to every request, which every tool on the case pays alike. A figure the run could not measure is a dash, never a zero. The meter and the relays are tested on every push, the meter against a load whose cost is known (`scripts/test-resources.ts`) and the relays against stand-ins for the services (`scripts/test-source-relay.ts`).

The verification run is capped at five minutes, thirty for the running-cost range. An indexer that has not finished by then is stopped there and verified on what it indexed, so it still gets a rate and a note saying how much data is missing.

Each scenario's own page documents its block range, contracts, entities and per-tool implementation notes.

## Reliability

The reliability table answers a different question from the ones above, and is
built differently. There is no rate to measure: each column is a list of checks
a tool either passes or does not - its database restarting under it, the chain
rewriting blocks it had already stored, a node that stalls, a `symbol()` that
returns nothing - and the published number is simply how many of them it passed
over how many it was asked. Checks are not weighted against each other, because
a weighting is an opinion the arithmetic would hide; a cell reading `4 / 6` is a
claim about which four, and the linked page names them. A check the run could
not put leaves the fraction rather than counting as a failure, so a column
nothing could be measured in shows a dash rather than `0 / n`.

Those scenarios do not read a real chain. They serve one: a nine-block reorg, a
thirty-second outage and a log index of `0xffffffe2` cannot be arranged on a
real network on demand, and could never be arranged twice the same way, so the
suite makes up a chain that does all three identically every run. The cost is
that every tool is measured on its RPC ingestion path, whatever it reads in
production; the source column says so.

Every scenario runs more than once, three times by default, against a fresh
chain and a fresh database each time, and a check passes only if it passed
every run. A check is a claim rather than a measurement: one that holds two
times in three is not a weaker claim but a worse one, so a check that failed
once is published as a failure with the count in its note. The measures beside
the scores are measurements, so those are the median of the runs.

Only tools that read plain RPC can be measured this way, since the benchmark
cannot make HyperSync or SQD Network reorg on request; a tool with its own
network is measured on its RPC row instead, and the page below lists every
tool and says which of the two it is.

Each scenario, each check and what a pass means is in
[reliability/README.md](./reliability/README.md), which is generated
from the same catalog the scores are computed from - so what a number means and
how it was reached cannot drift apart. That page ends with the failures the
suite does not yet provoke and what each would take to build, because a full
column means a tool survived the situations someone thought to write down, which
is a smaller claim than "reliable".
