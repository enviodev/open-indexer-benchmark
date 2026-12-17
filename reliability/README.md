# Reliability Scenarios

The throughput tables answer one question: how fast. These answer the other one
- what happens when something goes wrong. A database restarts under the
indexer, the chain rewrites six blocks it had already stored, a provider starts
answering 429 to everything, a token's `symbol()` returns no data at all. None
of that is exotic; all of it is a Tuesday. What differs between tools is whether
it costs throughput, costs data, or costs someone their evening.

## How these scenarios are run

Every scenario runs against a chain the benchmark makes up
([`reliability/lib/chain-mock.ts`](./lib/chain-mock.ts)) rather than a real network,
for the reason that makes the scores mean anything: a nine-block reorg, a node
that stalls for exactly thirty seconds, and a log index of `0xffffffe2` cannot
be arranged on a real chain on demand, and could never be arranged twice the
same way. The mock chain does all three on request, identically, every run. The
blocks, their logs and their hashes are derived from the block number and the
branch it sits on, so a replacement block after a reorg is genuinely a different
block carrying different data - which is what makes "did the tool roll back?" a
question with an observable answer.

The indexer under test is otherwise run exactly as the throughput scenarios run
it: the tool's own production command, its own database, no benchmark-specific
configuration. Each tool implements the same small project - a transfer per
log, a running balance, and one row written from a contract read - under
[`reliability/`](.), started by the same drivers the throughput suite uses.
What the harness does is start the chain, provoke it, and read the tool's
tables directly.

One thing the harness does start: HyperIndex connects to a Postgres it expects
to be running already, where every other tool brings its own up. Both Envio
rows would otherwise index nothing, so the suite starts one on that port before
running them, and leaves alone whatever is already there.

**Every scenario runs more than once**, three times by default, against a fresh
chain and a fresh database each time, and a check passes only if it passed
every run. This is not noise reduction. A measurement is allowed to be noisy; a
check is a claim that a tool does something, and one that holds two times in
three is not a weaker claim but a worse one - an indexer that survives a
database restart unless the restart lands mid-batch has not survived it. A
check that failed once in three is published as a failure, with the count in
the note. The measures beside the scores are measurements, so those are the
median of the runs, and the spread is printed in the run log.

**What this cannot tell you.** A mocked chain is an RPC endpoint, so every tool
is measured on its RPC ingestion path. A tool that reads its own network in
production may behave differently there, and nothing here claims otherwise -
the source column says which path was measured, the same way it does for
throughput.

### Why a generated chain, and not a real node

[Anvil](https://getfoundry.sh/anvil/overview) can reorg on demand -
`anvil_reorg` rewinds by a depth and mines replacement blocks - and it would
be a better chain than this one in every respect that is about being a chain:
real receipts, real hashes, real ordering, a real ERC-20 to read. It was the
first option considered, and it is the obvious way to run the reorg and head
latency scenarios if this ever outgrows a generated chain.

It is not what these scenarios use, for two reasons.

Half of what they do is not about the chain at all. A node that answers 429 for
thirty seconds, refuses a block range, serves the same log twice in one
response, or reports a head lower than the one it reported a second ago - none
of that is a chain doing something. It is a *provider* doing something, and no
real node will do any of it on request. Ten of the checks here are exactly
that.

And one of them is impossible on a real chain by construction. A log index of
`0xffffffe2` is what some providers emit for synthetic logs, and is what
[ponder-sh/ponder#2373](https://github.com/ponder-sh/ponder/pull/2373) was
opened about. A real EVM numbers logs sequentially within a block and would
need four billion of them in one.

The honest version of the alternative is a fault-injecting proxy in front of
anvil, which would get both halves - and this repository already puts a proxy
in front of a real endpoint for the contract-call scenario, so the shape is
familiar. That is a good direction and nothing here forecloses it: the tools
are pointed at a URL, and what serves it is one module.

**The cost of a generated chain, and what is done about it.** It serves the
methods someone thought to write down. An indexer reaching for another gets an
error, fails to index, and - left alone - would be published as a tool that
cannot handle reorgs, which would be this benchmark reporting its own gap as a
finding about somebody else's software. So it is not left alone: the chain
counts every method it refused, and a scenario that saw one publishes its
failures as *unmeasured*, naming the method. A gap in the benchmark shows up as
a dash and a to-do against
[`chain-mock.ts`](./lib/chain-mock.ts), never as a score.

## How a score is put together

There is nothing to it, on purpose. Every check below either passes or does
not. A cell in the results table is the passes over the asks - `4 / 6` - and
the overall column is the same sum across the whole suite.

Checks are not weighted against each other. A weighting would be an opinion
buried in the arithmetic, deciding on your behalf that losing rows is worth one
and a half times taking a minute to notice, and leaving a number nobody can
argue with. `4 / 6` is a claim about *which four*, and this page names them.

Two consequences, stated rather than corrected for. A check has to be worth
asking on its own, since each one moves the number by the same amount - a
trivial check would dilute its column. And a column with more checks pulls
harder on the overall than one with fewer, so the overall is a count of
questions answered, not a verdict weighted by importance. Read the columns.

A check the run could not put - the tool exited before the scenario reached it,
the case does not apply - is scored as neither pass nor fail. It leaves the
fraction entirely, so a score is always over what was actually asked. A column
where nothing could be measured publishes a dash, never `0 / n`: "not
measured" and "measured, passed nothing" are opposite findings and the table
keeps them apart.

There is no total to aim for and no passing mark. A tool that answers every
question in this file is a tool that survived the situations someone thought to
write down, which is not the same as a reliable tool - see
[what this does not measure](#not-measured) at the end.

## The scenarios

- [**crash recovery**](#crash-recovery) - What happens when the indexer, or the database under it, is killed and comes back.
  - [The database goes away](#db-restart)
  - [The indexer is killed mid-batch](#process-kill)
  - [The indexer is asked to stop](#graceful-shutdown)
- [**reorgs**](#reorgs) - Whether the data still matches the chain after the chain rewrites itself, in the awkward ways it really does.
  - [The chain rewrites itself](#reorg-cases)
- [**rpc faults**](#rpc-faults) - Whether a node that errors, stalls, rate limits, contradicts itself or stops announcing new blocks costs throughput or costs data.
  - [The node stops answering](#rpc-outage)
  - [Everything wrong at once](#rpc-chaos)
  - [The node refuses the question](#rpc-limits)
  - [The node contradicts itself](#rpc-inconsistency)
  - [The subscription goes quiet](#subscription-stall)
- [**data fidelity**](#data-fidelity) - Whether values that are unusual but entirely legal - an empty symbol, a log index near the 32-bit ceiling - are stored, refused, or fatal.
  - [Legal values that break things](#awkward-values)
- [**head latency**](#head-latency) - How long after a block is published its rows are readable - over a WebSocket where the tool can subscribe to new blocks - and whether that holds up across a chain rewrite.
  - [From block to row](#block-to-row)
  - [From block to row, on a replayed Base](#block-to-row-base)

<a id="coverage"></a>

## Which tools are measured

| tool | source | status |
| --- | --- | --- |
| Envio Indexer | RPC | measured |
| Envio Subgraph | RPC | measured |
| Ponder | RPC | measured |
| Rindexer | RPC | measured |
| Squid SDK | RPC | measured |
| Subgraph | RPC | measured |
| SubQuery | RPC | measured |
| Envio Indexer | HyperSync | reads HyperSync, which the benchmark cannot make reorg or fail on demand; the Envio Indexer's RPC row is measured instead |
| Envio Indexer (ClickHouse) | HyperSync | reads HyperSync, which the benchmark cannot make reorg or fail on demand; the Envio Indexer's RPC row is measured instead |
| Envio Subgraph | HyperSync | reads HyperSync, which the benchmark cannot make reorg or fail on demand; the Envio Subgraph's RPC row is measured instead |
| Rindexer | HyperSync | reads HyperSync, which the benchmark cannot make reorg or fail on demand; Rindexer's RPC row is measured instead |
| Squid SDK | SQD Network | reads SQD Network, which the benchmark cannot make reorg or fail on demand; the Squid SDK's RPC row is measured instead |
| Substreams | StreamingFast | reads a StreamingFast endpoint rather than plain RPC, which the benchmark cannot make reorg or fail on demand |
| Carbon | RPC | indexes Solana, and the generated chain is an Ethereum node; provoking a Solana indexer needs a Solana chain to provoke |

A tool needs two things to appear in the results: an RPC path the generated
chain can serve, and an implementation of the case above for its framework.
Any row marked *not yet* is waiting only on the second, and adding one is the
whole of what it takes - the drivers, the scenarios, the scoring and the table
are already common to every tool.

A project that cannot implement one of the three entities loses the checks
that read it, and nothing else: they come back unmeasured, so that column's
denominator is smaller rather than its numerator being lower. No row is in
that position today: every project writes all three.

<a id="crash-recovery"></a>

## Crash recovery

What happens when the indexer, or the database under it, is killed and comes back.

3 scenarios, 11 checks between them; the column counts all of them together.

<a id="db-restart"></a>

### The database goes away

Postgres restarts. It happens for maintenance, for a failover, for an OOM kill, and it happens without warning to the process connected to it. What separates tools here is not whether they notice - everyone notices - but what they do next: reconnect and carry on, or exit and wait for a human. An indexer that needs a human is an indexer that is down until someone is awake.

**What the harness does.** The tool indexes a fixed range from the mock chain. Once it has written a few hundred transfers the range is extended by two thousand blocks, and as soon as the tool has written something from the extension - so it is, by construction, partway through a backfill - its Postgres container is stopped for ten seconds and started again. While it is down, its port accepts connections and closes them straight away, as PgBouncer, a cloud SQL proxy or Docker's own port proxy does in front of a restarting database, rather than refusing them. The tool is left alone: nothing restarts it, and whatever it does next is the measurement. It counts as indexing again when it writes something new within about a minute of the database coming back - after ten seconds for the writes it was holding to land, so a queued batch flushed on reconnect is not mistaken for a tool that recovered. Once the range is finished - by the tool, or by the harness restarting it after it gave up - the data is checked against ground truth. The whole thing is then repeated with the tool tracking the head rather than backfilling, because a tool holding a batch of head blocks in memory has more to lose than one that can simply re-fetch. Finally the container is frozen rather than stopped, for twenty seconds, which leaves its connections open and answers nothing on them.

| check | what a pass means |
| --- | --- |
| keeps indexing after the database restarts mid-sync | The tool writes something new within about a minute of Postgres coming back - on its own, or after the harness started it again. A tool that recovers only after a longer backoff is down for that long every time the database blinks, and at the head that is data an application is not seeing. Exiting is a real cost and it is published beside this score as "restarts needed" rather than counted twice: a tool that comes back and gets the data right recovered, however ungracefully, and the checks below are what say whether the data is right. What fails here is the tool that indexes nothing more, restart or no restart. |
| keeps picking up new blocks after the database restarts | The same, while tracking the head. Separate from the backfill check because the two are different code paths in most tools, and because at the head a lost in-flight batch is data an indexer will not naturally come back for. |
| recovers by itself when an unresponsive database comes back | The database is frozen rather than stopped - SIGSTOP, so the connections stay open and no query is ever answered - and the tool starts indexing again by itself once it is thawed. This is the one outage where needing a restart is the finding rather than a cost: nothing crashed, no error was raised, and every health check still answers, so nothing tells anybody there is something to restart. A tool with a statement timeout comes back on its own; one without waits in the silence until somebody notices the data is an hour old. |
| loses no data when the database restarts | Once the range is complete - restarting the tool by hand if it will not restart itself - every row matches ground truth. This is scored separately from survival because the two failures are unrelated: a tool can crash and recover perfectly, and a tool can stay up while quietly skipping the batch it was mid-write on. |
| counts nothing twice when the database restarts | The other half of the same question. A batch retried after a failed commit must not land twice: the row count matches ground truth exactly, and no aggregate - a balance, a running total - has been applied more than once. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| restarts needed *(shown in the results table)* | count | How many times the harness had to start the indexer again for it to finish the range. Zero is a tool that recovered on its own. This is reported rather than scored because the score already says the tool did not survive; what an operator wants to know next is how often they would have been paged. |
| time to resume | s | Seconds from Postgres accepting connections again to the tool's progress moving again. A tool with a long fixed backoff is not broken, but it is minutes behind by the time it notices, and at the head that is the whole story. |

<a id="process-kill"></a>

### The indexer is killed mid-batch

A deploy, an OOM, a node draining - the process disappears without getting to finish what it was writing. Restart correctness is the property that decides whether that is a non-event or a silent corruption, and it is close to unobservable from the outside: a tool that resumes two blocks early looks exactly like one that resumed correctly, until an aggregate is compared against ground truth.

**What the harness does.** The tool indexes a fixed range and is sent SIGKILL - no chance to flush, no shutdown hook - partway through, then started again against the same database with no other change. This is done at three different moments, one of them chosen to land while a batch is being committed. The final data is compared against ground truth, and the tool's own progress marker against where it actually resumed from.

| check | what a pass means |
| --- | --- |
| catches up again after the process crashes | The restarted process continues from its own recorded position rather than starting over or refusing to start. A tool that re-indexes the range from scratch passes this check - it is correct, just expensive - and the cost shows up as re-indexed blocks in the measures below. |
| leaves no gap in the data where it crashed | Every event in the range is present afterwards. The blocks around the kill are the ones to watch: a tool that advances its checkpoint before the rows it covers are durable loses exactly the batch it was holding, and nothing later will go back for it. |
| counts nothing twice after a crash | Aggregated entities match ground truth exactly. This is where a checkpoint that is behind the data bites: replaying blocks that were already written is harmless for an insert and wrong for a balance, and only a scenario that kills the process mid-commit will show it. |
| never shows half-written data during a crash | The database is read immediately after the kill, before the restart. Either the batch is entirely there or entirely absent - a partial batch visible to a reader means anything querying the indexer during a crash gets an inconsistent answer. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| blocks re-indexed | blocks | How far back the tool resumed from, past the last block it had written. Small is efficient, zero is suspicious, and large means every deploy costs real time. |

<a id="graceful-shutdown"></a>

### The indexer is asked to stop

The ordinary case, and the one most likely to be assumed rather than tested: SIGTERM, the signal every orchestrator sends before it kills. A tool that treats it as an abort is doing the crash path on every deploy - which is fine if the crash path is sound, and a slow leak of duplicated aggregates if it is not.

**What the harness does.** The tool is sent SIGTERM while indexing, and given fifteen seconds. What it does with them, its exit code, and the state it leaves behind are recorded, then it is restarted and the range finished.

| check | what a pass means |
| --- | --- |
| shuts down within 15 seconds when asked | The process exits zero without needing SIGKILL. A tool that ignores SIGTERM entirely is killed by its orchestrator every time, so its real shutdown path is the crash path above. |
| leaves correct data behind when it stops | What is in the database after the stop matches the chain: no duplicated rows, no amounts that were never on the chain, no balances left half-applied. This is the state the next start reads and builds on, so whatever is wrong here is wrong from then on - a restart continues from it rather than rechecking it, and the error is still there weeks later with nothing in any log to say where it came from. |

<a id="reorgs"></a>

## Reorgs

Whether the data still matches the chain after the chain rewrites itself, in the awkward ways it really does.

One scenario, 8 checks.

<a id="reorg-cases"></a>

### The chain rewrites itself

Every indexer claims to handle reorgs, and a one-block reorg where an event's value changes is genuinely easy. The cases that separate tools are the ones that are hard to arrange on a real chain and therefore rarely tested: a reorg that removes an event rather than changing it, a reorg deeper than the tool's unfinalised window, a reorg that happens while the tool is offline, and a second reorg arriving while the first is still being unwound. Each is one check below, because a tool can pass any of them and fail the rest.

**What the harness does.** The tool tracks the head of the mock chain while the chain is rewritten to order. Each case rewrites a stated depth, either replacing the events in those blocks with different ones or dropping them entirely, and then the chain is advanced past the rewrite and left alone until the tool has caught up. The data is compared against the chain as it finally stands - the check is not that the tool noticed, it is that what it holds is what is on the chain.

| check | what a pass means |
| --- | --- |
| handles the chain replacing its latest block | The head block is replaced with one carrying different transfer amounts. Afterwards the stored amounts are the new ones. The baseline case: a tool that fails here has no reorg handling at all. |
| handles the chain switching to a shorter fork | Six blocks are replaced by three, so the canonical chain is shorter than the one the tool has already stored and its head has to move backwards. An indexer that only ever moves forward - overwriting each block as it reads it, never deleting - handles every other reorg on this page and silently keeps three blocks' worth of rows that are on no chain at all. |
| removes an event the chain dropped | The replacement blocks carry no logs. The rows for the discarded events must be gone, and any aggregate they contributed to must be back to what it was. This is the case an upsert-shaped rollback fails silently: writing the new state over the old works when there is new state, and does nothing at all when the event simply stopped existing. |
| picks up events a reorg puts into blocks it read as empty | Three blocks the tool has already read, holding none of its events, are replaced by three that hold some. A tool that keeps the hashes of only the blocks it got logs for has nothing stored at those heights to disagree with the new branch, so the reorg passes it by, and the events in the new blocks are never asked for. |
| stops, rather than carrying on, after a rewrite deeper than it can undo | Eighty blocks are rewritten - past the unfinalised window of every tool here, Ponder's sixty-five being the deepest - and this case runs last, because a tool that answers it by refusing leaves a database holding rows the chain no longer has, from blocks it had already called final. That is correct behaviour and it is also not a state to measure anything else in: run before the backfill case, it failed that one too, on the same rows. Handling it correctly is one thing; the check is that the tool either handles it or stops and says so. Stopping means writing nothing more on top of rows it cannot undo: exiting counts, and so does staying up and refusing every new block, which is what Ponder and the Squid SDK do. Carrying on with data it can no longer reconcile is the failing outcome. The depth is not arbitrary: at sixty this check was inside Ponder's rollback window, so the question it exists to ask was never put to the tool most likely to fail it. |
| catches a chain rewrite that happened while it was offline | The tool is stopped, the chain is rewritten beneath it, and it is started again. Nothing announced the reorg - the tool has to notice that the block it last recorded is no longer on the chain, by checking the hash rather than the height. A tool that resumes from its stored block number without verifying it continues from a fork that no longer exists. |
| keeps up with several chain rewrites in a row | Three reorgs in twelve seconds, the second landing while the first is still being rolled back. The end state has to match the chain. This is where reorg handling that assumes it runs to completion - a rollback that is not itself atomic - leaves a mixture of two branches. |
| catches a chain rewrite in blocks it is still syncing | The chain is rewritten at a height the tool has already indexed but has not yet caught up to, so the reorg is behind the head it is working towards. A tool that only checks for reorgs at the head walks straight past it. The rewrite sits 60 blocks below the new head, inside every tool's default rewrite window (Ponder's is the smallest, at 65 on this chain); one deeper than a tool is configured to undo is a setting, not a defect. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| time to reconcile | s | Seconds from the chain being rewritten to the database matching it again, averaged over the cases the tool got right. A tool that is correct in a minute and one that is correct in ten seconds both pass; an operator serving queries off the database cares which. |

<a id="rpc-faults"></a>

## Rpc faults

Whether a node that errors, stalls, rate limits, contradicts itself or stops announcing new blocks costs throughput or costs data.

5 scenarios, 19 checks between them; the column counts all of them together.

<a id="rpc-outage"></a>

### The node stops answering

Providers rate limit, time out, return 502s from a load balancer, and occasionally accept a request and never answer it. None of that is exceptional and all of it is temporary, so the only acceptable response is to retry and carry on. The failure modes worth finding are the two extremes: a tool that exits on the first error, and a tool that retries so eagerly it is indistinguishable from an attack on the provider that is already struggling.

**What the harness does.** While the tool indexes, the mock chain is made to fail in four ways in turn, thirty seconds each: JSON-RPC errors, HTTP 429 with a rate-limit body, HTTP 502, and accepting requests without ever answering them. The endpoint counts what arrives during each, so a retry policy can be seen rather than assumed. Then it heals, and the range is finished and verified.

| check | what a pass means |
| --- | --- |
| stays up while the RPC node is failing | The process is still running after all four windows. The stall is the one that catches tools out: an error comes back and can be reacted to, while a request that is simply never answered needs a client-side timeout to exist at all. |
| resumes once the RPC node recovers | Progress moves again within the scenario's patience of the endpoint healing. A tool that backed off exponentially without a ceiling is technically fine and practically down; how long it took is reported as a measure rather than judged at an arbitrary cut. |
| loses no data to failed RPC requests | The finished range matches ground truth. A range whose request failed has to be retried, not skipped - and a tool that treats an error body as an empty result set records the blocks it never read as blocks that held nothing. |
| backs off instead of flooding a failing RPC node | Requests during a fault window stay under twenty times the tool's own healthy rate. Not a correctness property, but the difference between a provider that recovers and one that stays down because every indexer pointed at it is retrying in a tight loop. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| time to resume | s | Seconds from the endpoint answering again to the tool's progress moving again. This is where a backoff with no ceiling shows up: the tool is not broken, it is just not looking yet. |

<a id="rpc-chaos"></a>

### Everything wrong at once

A provider having a bad hour does not fail every request and then stop. It fails one in ten, in several different ways, while an indexer is in the middle of a backfill - and the retry paths that each work on their own start interacting. This is the scenario that finds an indexer finishing its range hundreds of rows short without ever exiting, logging an error, or noticing.

**What the harness does.** For two minutes, one request in eight is broken while the chain keeps producing. The way it breaks changes every ten seconds, through JSON-RPC errors, HTTP 429, HTTP 502, a truncated body, a dropped socket, a block wrongly answered as missing, and getLogs requests that are never answered. The dice are seeded, so a run that finds something can be run again. Then the endpoint is left alone and the tool is given the scenario's full patience to finish the range, which is compared against ground truth.

| check | what a pass means |
| --- | --- |
| stays up through a spell of flaky RPC | The process is still running after two minutes of mixed faults. Every one of them is a condition a provider really produces, none of them lasts, and a tool that exits has turned a provider's bad hour into an outage of its own. |
| catches up once the RPC provider is healthy again | The tool reaches the head within the scenario's patience after the faults stop. A tool whose backoff has no ceiling, or that is still retrying a request the endpoint dropped, is indistinguishable from one that is down. |
| loses no data to flaky RPC | Every row the chain holds is in the database. This is the check the scenario exists for: a truncated body and a null block are both answers a careless client reads as "nothing there", and a tool that advances its cursor past them finishes looking finished, with holes nothing will come back for. |
| counts nothing twice while retrying | No row appears twice and no balance is off. The mirror of the check above: a request that fails after the node has served it is retried, and a tool that applies what comes back without checking what it already has doubles exactly the range it retried. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| requests broken | count | How many requests the endpoint broke during the scenario. Reported so a row that passed can be read as "passed with this much thrown at it" rather than "passed", since the count depends on how hard the tool was working at the time. |

<a id="rpc-limits"></a>

### The node refuses the question

Public endpoints cap what one request may ask for: a block range, a number of results, a response size. The caps differ per provider and are discovered by hitting them. A tool that splits its query and carries on is portable across providers; a tool that does not is pinned to whichever endpoint it was developed against.

**What the harness does.** The mock chain enforces a thousand-block ceiling on `eth_getLogs` and refuses any response over ten thousand logs, with the error strings the common providers use. The tool is pointed at it with no configuration hinting at either limit, and the endpoint records the widest range it was asked for.

| check | what a pass means |
| --- | --- |
| copes with a provider's block-range limit | The tool finishes the range, having retried with a smaller one rather than stopping. Configuring the limit up front is not a pass: the point is what happens against a provider whose caps were not known in advance. |
| copes with a provider's response-size limit | The same for the result-count cap, which needs a different response - a narrower range for the same span - and is the one more often left unhandled. |

<a id="rpc-inconsistency"></a>

### The node contradicts itself

The failure nobody plans for, because it should not happen and does: a load-balanced endpoint answering from two nodes at different heights, so the head goes backwards; a block hash that was valid a second ago and is not now; the same block served twice. A tool that trusts the endpoint's answers unconditionally will happily record any of it.

**What the harness does.** The chain is made to answer from behind for a while - a head lower than one already reported - to serve a block range twice in succession, to answer for the logs of the newest blocks from a replica that has not seen them yet or that is still on a branch a reorg replaced, to leave the blocks inside a range out of its answer, and a hash the tool has already used is reorged out from under a request in flight.

| check | what a pass means |
| --- | --- |
| keeps its data when an RPC node briefly reports an older block | The tool neither crashes nor rewinds its own data on the strength of one lagging answer, and carries on once the head recovers. Treating a lagging replica as a reorg is a real and expensive false positive. |
| counts nothing twice when the RPC node sends it twice | The same logs arriving a second time produce no second row and no doubled aggregate. Idempotent ingestion, tested by asking for it rather than hoping. |
| handles a block the RPC node briefly fails to return | Half the block lookups answer null for blocks the chain holds, for twenty seconds, while the logs in them are still served. This is not a rare condition: an endpoint behind a load balancer announces a head from one machine and is asked for it from another that is a second behind, and the honest answer that machine has is null. A tool that reads null as "no such block" and moves its cursor past it has a hole in its data that nothing will come back for; a tool that treats it as fatal is down for something that fixes itself. |
| keeps the events an RPC node briefly answers as empty | For twenty seconds at the head, eth_getLogs is answered by a replica three blocks behind, while the head and every block header come from one that is not. The replica has no error to give for a block it has not seen: it answers the range with the logs it has, which for the newest blocks is none. This is what a load-balanced provider does on a chain that makes blocks faster than its machines agree, and nothing in the response says so - the header the tool reads for the same block does, with a bloom filter that says the block holds logs. A tool that takes the empty answer at its word records those blocks as holding nothing and moves on, and since it believes it has them, it never asks again. |
| keeps the events an RPC node answers from a branch the chain left | Three empty blocks at the head are replaced by three that carry transfers, and for twenty seconds eth_getLogs is answered by a replica still on the branch that was replaced, while the head and every header come from the branch the chain switched to. The tool never sees the old branch's headers, so there is no stored hash for a reorg check to trip on, and since the old blocks held nothing there is not even a log hash to disagree with the header. The header's bloom filter says those blocks hold logs; a tool that stores the header's hash next to an empty answer has a hole that every later hash comparison agrees with. |
| keeps the events an RPC node leaves out of the middle of a range | Blocks arrive four at a time, and for twenty seconds a range answer leaves out the logs of the blocks inside it, while its first and last blocks, every header and every one-block read are right. A provider stitching a range together from backends at different heights answers this way. A tool that checks only the ends of a range, or only the blocks it got logs for, has a hole. |
| handles a block being replaced while it asks for it | A request against a hash the chain has reorged away comes back an error, not an empty result. The tool has to treat that as a reorg signal; treating it as a failed request and retrying forever is the stall this check finds. |

<a id="subscription-stall"></a>

### The subscription goes quiet

A tool that subscribes to new blocks over a WebSocket hears of them the moment they exist, and has swapped a failure mode it could see for one it cannot. A subscription can stop delivering without the socket closing - a load balancer moves the backend, a node restarts behind a proxy - and the connection stays up, answers pings and carries requests, and simply stops announcing blocks. A tool that relies on the announcements stops following the chain with no error anywhere.

**What the harness does.** Asked only of a tool that subscribes: the chain is served over a WebSocket as well as HTTP, and a tool that never calls eth_subscribe is not tested. Once it has caught up, the chain stops announcing new blocks on every subscription, without closing anything, and goes on producing one every two seconds. The tool has two minutes to notice - by polling, by resubscribing, by reconnecting - and catch up while the announcements are still silent. Then the announcements resume, and whatever the tool holds is checked against the chain.

| check | what a pass means |
| --- | --- |
| keeps following the chain when its block subscription goes quiet | The subscription stops announcing blocks while the socket stays open and every request is still answered. Passing means catching up with a chain that went on producing for the whole time. Tools that do not subscribe are not tested; they poll, and have nothing to go quiet. |
| fills in the blocks it was never told about | Once announcements resume, the next one names a head a minute of blocks past the last one the tool heard about. A tool that indexes what it is told about, rather than everything up to it, leaves that minute out. Asked of a tool whether or not it noticed the silence, since a tool that waited it out has the same gap to fill. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| time to catch up with the subscription silent | s | From the moment the announcements stopped to the moment the tool held every block the chain had produced. |

<a id="data-fidelity"></a>

## Data fidelity

Whether values that are unusual but entirely legal - an empty symbol, a log index near the 32-bit ceiling - are stored, refused, or fatal.

One scenario, 6 checks.

<a id="awkward-values"></a>

### Legal values that break things

Chain data is not the tidy subset a schema was designed around. A token's `symbol()` returns nothing at all; a string field holds a byte Postgres will not store in a text column; a provider emits a log index near the top of an unsigned 32-bit integer. None of these are corrupt data and all of them have stopped an indexer dead - the last one is exactly what ponder-sh/ponder#2373 was opened about. Every check here is a value that must land in the database as itself, or be refused loudly, but never take the process down.

**What the harness does.** The mock chain serves a token whose metadata calls answer awkwardly and blocks whose logs carry awkward values, and the case's handlers read that metadata and store it. The database is then read directly: the check is what is in the column, not what the tool logged.

| check | what a pass means |
| --- | --- |
| stores a token with an empty symbol | `symbol()` returns `0x` - no data, which is what a token that does not implement it does. The row must exist with a null symbol. Decoding empty returndata as an empty string is acceptable; crashing, skipping the row, or storing the literal text "undefined" is not. |
| stores a token name containing a hidden null character | The token's name contains `\u0000`, which is legal in a Solidity string and which Postgres will not accept in a `text` column. The tool has to store the row, with the character removed or replaced. A row that never arrives is token data missing, and is failed; a project with no token table at all is not tested. |
| indexes both of the events it is configured for | Every project in this suite handles two events - the transfers everything else here is about, and a MetadataUpdated the chain emits every twenty-five blocks - and both are stored. A tool that indexes the event it was written around and ignores the other passes every other check on this page, because every other check reads transfers. It is not a hypothetical failure: an earlier revision of this benchmark caught a no-code project doing exactly this, silently, with no error anywhere. |
| stores events with very large log indexes | Logs with index `0xffffffe2`, as some providers emit for synthetic logs. Storing it in a signed 32-bit column overflows and halts the backfill outright - the failure reported in ponder-sh/ponder#2373. The check is that the range finishes and the index round-trips. |
| stores the largest possible token amount correctly | A transfer of 2^256-1. The stored value must equal it exactly. Anything that goes through a double loses precision quietly, which is worse than failing. |
| keeps going through long runs of empty blocks | Five hundred blocks with no logs at all. The tool has to come out the other side: either its own position moves through them, or it holds rows from beyond them. A tool that does neither has stalled on a stretch of chain that asked nothing of it. Both answers count because the benchmark reads position from the rows written for two of these tools, which is the harness's choice rather than theirs. |

<a id="head-latency"></a>

## Head latency

How long after a block is published its rows are readable - over a WebSocket where the tool can subscribe to new blocks - and whether that holds up across a chain rewrite.

2 scenarios, 6 checks between them; the column counts all of them together.

<a id="block-to-row"></a>

### From block to row

Backfill throughput says how long a tool takes to catch up once. Head latency says what it is like to live with afterwards: the gap between a block being published and its rows being readable is the staleness of everything built on the indexer. It is a distribution rather than a number - the median is the ordinary experience, and the tail is the one that shows up as a bug report.

**What the harness does.** The mock chain publishes a block every two seconds for three minutes, stamping the wall clock as each becomes the head, and announces each one over a WebSocket to any tool that subscribes. Tools that can subscribe to new blocks - Envio, Ponder, the Squid SDK - are given the WebSocket, as anyone running them on a latency-sensitive chain would; the others poll over HTTP, and the difference is part of what is measured. The tool's database records when each transaction committed, and a block's latency is the commit of its rows minus its publication - exact, rather than bracketed by a poll. The distribution is reported rather than an average, because a tool that batches every thirty seconds and one that writes continuously can share a mean while feeling nothing alike. The last half minute repeats the exercise across a reorg, since that is when staleness costs the most.

| check | what a pass means |
| --- | --- |
| new data usually shows up within one block | Half of all blocks are readable within two seconds of being published. This is the property that lets an application read the indexer instead of the chain. |
| even the slowest 1% of new data shows up within 10 seconds | The tail matters more than the median for anything user-facing. A tool that flushes on a timer has a tail the length of its timer, whatever its median says. |
| keeps up with new blocks | The gap between the chain head and the tool's position never exceeds five blocks for more than fifteen seconds. A tool that cannot keep up with a two-second block time at the head is only ever catching up. |
| gets back to normal speed after a chain rewrite | The last four blocks are replaced by a fork one block longer, as a winning fork is. The tool has a minute to write past it, and the next fifteen blocks must then reach the database with a median latency no worse than twice what it managed before, or one block time. Reorg handling that pauses ingestion for a minute is a correctness win and an availability cost, and both belong in the record. Whether the rewrite was undone is not asked here: that is the reorgs column's check, and asking it twice would score one defect twice. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| new blocks by subscription |  | 1 when the tool subscribed to new blocks over the WebSocket it was offered, 0 when it polled. Published beside the median latency as "WS", because a subscribed tool hears of a block the moment it exists and a polling one up to an interval later, and the two numbers are not the same kind of number without it. |
| median latency | ms | Median milliseconds from a block being published to its rows being readable, on a chain answering at once from the same machine. |
| 99th percentile latency | ms | The tail, over the same run. |
| worst lag behind the head | blocks | The largest gap seen between the chain head and the tool's position. |

<a id="block-to-row-base"></a>

### From block to row, on a replayed Base

From block to row asks its question of a chain that answers instantly and holds nothing but the token being indexed. This asks it of a chain that looks like one people index: a minute of Base, five blocks a second, with every transaction and every log it really held, served over a network that charges for what it carries. A tool that reads more than it needs pays for it here, as it would against a real endpoint.

**What the harness does.** A minute of Base was recorded at its head - 302 blocks, every transaction and every log, read once the blocks had settled (reliability/record.ts). Once the tool has caught up with an ordinary chain, the mock chain replays the recording on its own schedule, a block every 203ms. The busiest ERC-20 in the recording, USDC, is served under the projects' token address, so the projects index real transfers unchanged; every other contract's logs stay, so a tool that reads a whole block pays for all of them, and every block's logsBloom is rebuilt from the logs it now holds. Every answer is delayed by a fixed 150ms round trip plus its size at 3MB/s, and a block announced over the WebSocket by half the round trip plus its size, so a run costs the same twice and a larger answer always costs more. A block's latency is the commit of its rows minus its publication, over the blocks that hold a transfer.

| check | what a pass means |
| --- | --- |
| even the slowest 1% of a real chain's new data shows up within 10 seconds | The 99th percentile of the replayed blocks' latency is within ten seconds. The network adds at least a round trip to every block, so this is about what a tool does on top of it: batching, re-reading, or waiting on a timer. |
| keeps up with a real chain's five blocks a second | The gap between the chain head and the tool's position never exceeds fifty blocks - ten seconds of Base - for more than fifteen seconds. A tool that pays the round trip once per block in sequence cannot keep up with a block every 203ms, however fast it is on its own machine. |

Reported alongside the score, and not part of it:

| measure | unit | what it says |
| --- | --- | --- |
| median latency *(shown in the results table)* | ms | Median milliseconds from a replayed block being published to its rows being readable. Published in the table's head latency column, with the 99th percentile beside it. |
| 99th percentile latency | ms | The tail, over the same replay. |
| worst lag behind the head | blocks | The largest gap seen between the chain head and the tool's position, in Base's 203ms blocks. |
| served per block | KB | Kilobytes the chain sent the tool per replayed block, answers and announcements together. The network charges for every one of them. |
| requests per block |  | Requests the tool made per replayed block, over HTTP and the WebSocket. |
| calls per block |  | JSON-RPC calls the tool made per replayed block, a batch counted as the calls in it. What a provider serves, and bills, is the calls; requests per block counts the round trips they took. |
| CPU per block | ms | CPU milliseconds the tool used per replayed block: every process the harness started for it, moved into a cgroup of its own before it ran, and every container it started other than its database. Read from the kernel's counters over the replay alone. |
| database CPU per block | ms | CPU milliseconds the tool's database container used per replayed block, over the same replay. |
| peak memory | MB | The tool's largest working set over the replay, sampled every half second: what its cgroups held minus the file cache they could give back. |
| database peak memory | MB | Its database container's largest working set over the same replay. |

<a id="not-measured"></a>

## What this does not measure

Everything above is a situation someone thought to write down. These are the
ones already identified as fair game and not yet built - published here rather
than left in an issue tracker, because a tool that passes every check above has
passed every check above, and that is a smaller claim than "reliable".

Suggestions are welcome, and so are pull requests: adding one is a matter of
moving its entry up into [`reliability/lib/scenarios.ts`](./lib/scenarios.ts)
and teaching the harness to provoke it.

| candidate | column it would join | why it matters | what it would take |
| --- | --- | --- | --- |
| Determinism across two identical runs | data fidelity | A tool that processes several block ranges at once can produce different aggregates on two runs over the same range, and nothing about a single run reveals it. It surfaces later as a database that disagrees with a rebuild of itself, which is the hardest class of bug to argue about with a vendor. | Index the same fixed range twice from a clean database and compare the two checksums. Costs a second run per tool and nothing else; this is the cheapest candidate on the list. |
| A handler that throws | crash recovery | User code fails - a bad decode, a null where one was not expected, a division by zero on an empty pool. What the tool does then is a design decision that is rarely documented and never the same twice: retry the event, skip it, stop the indexer, or write the row without it. Each is defensible; silently skipping is the one that loses data without saying so. | Serve a block whose log decodes to a value the case's handler divides by, and watch what reaches the database and what reaches the exit code. |
| Backpressure when the database is slow | crash recovery | A database under load does not fail, it slows down. An indexer that keeps fetching regardless grows its in-memory queue until the process is killed, and the crash then looks like an OOM with no cause. An indexer that throttles gets slower and stays up. | Put a proxy in front of Postgres that adds a hundred milliseconds to every statement, index at the head, and record resident memory. The check is that memory stays bounded, not that throughput holds. |
| Crash-loop on poison state | crash recovery | The worst outage shape there is: a tool that crashes on something in its own database, restarts, reads it again, and crashes again, forever, with no way through short of wiping and re-indexing. | Combine two checks the suite already has - the NUL byte in a string, and the process kill - so the tool restarts into the row it died on, then count restarts before progress moves. |
| Reading the indexer while it is reorging | reorgs | Correct data eventually is not the same as correct data throughout. An application querying an indexer mid-rollback can see a state that was never on the chain - the old rows deleted and the new ones not yet written - which is a consistency claim most tools have never had to make out loud. | Poll the tool's own API, not its tables, across a reorg, and check that every response is a state the chain actually held. |
| Schema change on restart | a new column | The everyday operation nobody scores: a column is added and the tool is restarted against a database written by the previous schema. Refusing to start is a fine answer, re-indexing from scratch is a fine answer, and quietly serving a mixture of the two shapes is not. | Index a range, change the schema, restart, and record which of the three happens. Needs a second schema per tool, which is why it is a candidate rather than a scenario. |
| Multi-chain skew | a new column | Most production indexers read more than one chain, and the interesting failure is one chain stalling: does the other keep going, or does a shared checkpoint hold it back until both are stuck? | Serve two mock chains and stall one. Cheap to arrange, and needs a second network in every tool's project - the reason it is not in the first cut. |
| Disk exhaustion | a new column | Postgres out of space is a distinct failure from Postgres gone: writes fail while reads succeed, indefinitely, and a tool that treats it as a transient error retries forever without saying anything useful. | Cap the database volume and index past it. Harder to make deterministic than the rest of the list, since what fails first depends on the tool's write pattern. |

---

_This page is generated from [`reliability/lib/scenarios.ts`](./lib/scenarios.ts)
by `node scripts/build-reliability-doc.ts`. Edit the catalog, not this file: it is the same
source the scores are computed from, so what a check is worth and what it means cannot drift apart._
