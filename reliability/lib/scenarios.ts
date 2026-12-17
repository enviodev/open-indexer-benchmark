// What the reliability suite asks of an indexer, and what it has yet to ask.
//
// The performance scenarios ask one question - how fast - and the answer is a
// number the run produces on its own. Reliability has no such number. What it
// has is a list of things that go wrong in production, each of which an indexer
// either survives or does not, so the suite is written as that list: scenarios,
// each holding checks, each check a single claim that is either true of a tool
// or is not.
//
// This file is the only place that list exists. The score table's columns, the
// weights behind every published number, and the page a reader lands on when
// they follow a score all come from here, so a check cannot be scored without
// being explained, and cannot be explained differently from the way it is
// scored. Adding a scenario is adding an entry here; everything downstream -
// the detail page, the columns, the totals - follows.
//
// Every scenario runs against the chain in ../chain-mock.ts rather than a real
// network. The whole point is arranging moments that a real chain will not
// arrange on demand and will never arrange twice the same way: a nine-block
// reorg, a node that stops answering for thirty seconds, a token whose
// `symbol()` returns nothing. A made-up chain does all three on request, which
// is what makes the result a score rather than an anecdote.
//
// The cost of that is what the suite cannot say. A mocked chain is an RPC
// endpoint, so a tool is measured on its RPC path; the same tool reading its
// own network may behave differently, and nothing here claims otherwise. The
// source column says which path was measured, the same way it does for
// throughput.

/** A group of scenarios, published as one column of the reliability table. */
export interface Group {
  id: string;
  title: string;
  /** What the column means, in one sentence, for the table's own reader. */
  blurb: string;
}

export const GROUPS: Group[] = [
  {
    id: "crash-recovery",
    title: "crash recovery",
    blurb:
      "What happens when the indexer, or the database under it, is killed and comes back.",
  },
  {
    id: "reorgs",
    title: "reorgs",
    blurb:
      "Whether the data still matches the chain after the chain rewrites itself, in the awkward ways it really does.",
  },
  {
    id: "rpc-faults",
    title: "rpc faults",
    blurb:
      "Whether a node that errors, stalls, rate limits, contradicts itself or stops announcing new blocks costs throughput or costs data.",
  },
  {
    id: "data-fidelity",
    title: "data fidelity",
    blurb:
      "Whether values that are unusual but entirely legal - an empty symbol, a log index near the 32-bit ceiling - are stored, refused, or fatal.",
  },
  {
    id: "head-latency",
    title: "head latency",
    blurb:
      "How long after a block is published its rows are readable - over a WebSocket where the tool can subscribe to new blocks - and whether that holds up across a chain rewrite.",
  },
];

/**
 * One claim about a tool that a run makes true or false.
 *
 * Checks are not weighted against each other. A weighting would be a second
 * opinion buried inside the arithmetic - someone deciding that losing rows is
 * worth twice as much as taking a minute to notice - and it would leave a
 * published number that no reader can reconstruct. Counting instead makes the
 * score exactly as strong as the list it is drawn from: "4 of 6" is a claim
 * about which four, and the page behind it names them.
 *
 * The consequence is that a check has to be worth asking on its own. A trivial
 * one dilutes the column it sits in, which is a better problem than a weight
 * nobody can argue with.
 */
export interface Check {
  id: string;
  /** Short enough for a failure note under the table. */
  label: string;
  /**
   * What is wrong when this check fails, in a reader's terms.
   *
   * The label is an assertion the tool either meets or does not - "catches
   * a chain rewrite in blocks it is still syncing" - which reads oddly as a
   * finding. The results table is
   * read by people who did not write the suite, and a column below full marks
   * has to say what breaks, not which sentence stopped being true.
   *
   * Written "Impact: trigger" - what it costs whoever runs the tool, from a
   * short vocabulary a reader learns once ("Missing data", "Wrong balances",
   * "Stops indexing"), then what set it off in plain words. The table sets
   * the impact in bold; scripts/test-reliability.ts holds the vocabulary and
   * fails a phrase that strays from it.
   */
  failing: string;
  /** What the harness does, and what counts as a pass. Becomes the detail page. */
  detail: string;
}

/**
 * A published measurement that is reported but not scored - the number a
 * reader wants after the verdict. How many times a tool had to be restarted by
 * hand is the clearest example: the score says it did not survive, and this
 * says what surviving it would have cost an operator.
 */
export interface Measure {
  id: string;
  label: string;
  unit: string;
  detail: string;
  /**
   * Publish this number in the score table itself, beside its group's score.
   * At most one per group: a cell has room for the verdict and one number, and
   * the number worth the room is the one an operator would ask for next.
   */
  headline?: boolean;
  /**
   * A yes-or-no reading - 1 or 0 - that qualifies its group's headline rather
   * than being a number of its own: when it reads 1, this word follows the
   * headline in the cell. "180ms, WS" says the tool was given, and used, a
   * WebSocket; the reader comparing it with a polled 700ms needs to know.
   */
  tag?: string;
  /** Word the headline number is printed with, e.g. "2 restarts". */
  abbr?: string;
  /** Name the number is printed after in the cell, e.g. "p99 900ms". */
  short?: string;
  /**
   * Another measure of the same scenario printed after the headline: a tail
   * beside its median reads as one distribution, where either alone hides
   * half of it.
   */
  alongside?: string;
}

export interface Scenario {
  id: string;
  title: string;
  group: string;
  /** One paragraph: why this is worth a column of anyone's attention. */
  summary: string;
  /** What the harness actually does, step by step. */
  method: string;
  checks: Check[];
  measures?: Measure[];
  /**
   * Hand the tool a WebSocket source as well, if it can use one. Only where
   * the question is how soon a tool hears of a block: a tool that can
   * subscribe would be set up to on any chain where latency matters, and
   * polling is what it is measured by otherwise. Everywhere else the tools
   * read plain HTTP, so every fault the other scenarios inject lands on the
   * path they actually use.
   */
  websocket?: boolean;
}

export const SCENARIOS: Scenario[] = [
  // ── Crash recovery ───────────────────────────────────────────────────
  {
    id: "db-restart",
    title: "The database goes away",
    group: "crash-recovery",
    summary:
      "Postgres restarts. It happens for maintenance, for a failover, for an OOM kill, and it happens without warning to the process connected to it. What separates tools here is not whether they notice - everyone notices - but what they do next: reconnect and carry on, or exit and wait for a human. An indexer that needs a human is an indexer that is down until someone is awake.",
    method:
      "The tool indexes a fixed range from the mock chain. Once it has written a few hundred transfers the range is extended by two thousand blocks, and as soon as the tool has written something from the extension - so it is, by construction, partway through a backfill - its Postgres container is stopped for ten seconds and started again. While it is down, its port accepts connections and closes them straight away, as PgBouncer, a cloud SQL proxy or Docker's own port proxy does in front of a restarting database, rather than refusing them. The tool is left alone: nothing restarts it, and whatever it does next is the measurement. It counts as indexing again when it writes something new within about a minute of the database coming back - after ten seconds for the writes it was holding to land, so a queued batch flushed on reconnect is not mistaken for a tool that recovered. Once the range is finished - by the tool, or by the harness restarting it after it gave up - the data is checked against ground truth. The whole thing is then repeated with the tool tracking the head rather than backfilling, because a tool holding a batch of head blocks in memory has more to lose than one that can simply re-fetch. Finally the container is frozen rather than stopped, for twenty seconds, which leaves its connections open and answers nothing on them.",
    checks: [
      {
        id: "recovers-backfill",
        label: "keeps indexing after the database restarts mid-sync",
        failing: "Stops indexing: never recovers after the database restarts mid-sync",
        detail:
          "The tool writes something new within about a minute of Postgres coming back - on its own, or after the harness started it again. A tool that recovers only after a longer backoff is down for that long every time the database blinks, and at the head that is data an application is not seeing. Exiting is a real cost and it is published beside this score as \"restarts needed\" rather than counted twice: a tool that comes back and gets the data right recovered, however ungracefully, and the checks below are what say whether the data is right. What fails here is the tool that indexes nothing more, restart or no restart.",
      },
      {
        id: "recovers-head",
        label: "keeps picking up new blocks after the database restarts",
        failing: "Stops indexing: stops picking up new blocks after the database restarts",
        detail:
          "The same, while tracking the head. Separate from the backfill check because the two are different code paths in most tools, and because at the head a lost in-flight batch is data an indexer will not naturally come back for.",
      },
      {
        id: "recovers-pause",
        label: "recovers by itself when an unresponsive database comes back",
        failing: "Stops indexing silently: hangs with no error when the database stops responding",
        detail:
          "The database is frozen rather than stopped - SIGSTOP, so the connections stay open and no query is ever answered - and the tool starts indexing again by itself once it is thawed. This is the one outage where needing a restart is the finding rather than a cost: nothing crashed, no error was raised, and every health check still answers, so nothing tells anybody there is something to restart. A tool with a statement timeout comes back on its own; one without waits in the silence until somebody notices the data is an hour old.",
      },
      {
        id: "no-loss",
        label: "loses no data when the database restarts",
        failing: "Missing data: rows lost when the database restarts",
        detail:
          "Once the range is complete - restarting the tool by hand if it will not restart itself - every row matches ground truth. This is scored separately from survival because the two failures are unrelated: a tool can crash and recover perfectly, and a tool can stay up while quietly skipping the batch it was mid-write on.",
      },
      {
        id: "no-duplicates",
        label: "counts nothing twice when the database restarts",
        failing: "Wrong balances: some transfers counted twice after a database restart",
        detail:
          "The other half of the same question. A batch retried after a failed commit must not land twice: the row count matches ground truth exactly, and no aggregate - a balance, a running total - has been applied more than once.",
      },
    ],
    measures: [
      {
        id: "manual-restarts",
        label: "restarts needed",
        unit: "count",
        headline: true,
        abbr: "restarts",
        detail:
          "How many times the harness had to start the indexer again for it to finish the range. Zero is a tool that recovered on its own. This is reported rather than scored because the score already says the tool did not survive; what an operator wants to know next is how often they would have been paged.",
      },
      {
        id: "resume-seconds",
        label: "time to resume",
        unit: "s",
        detail:
          "Seconds from Postgres accepting connections again to the tool's progress moving again. A tool with a long fixed backoff is not broken, but it is minutes behind by the time it notices, and at the head that is the whole story.",
      },
    ],
  },
  {
    id: "process-kill",
    title: "The indexer is killed mid-batch",
    group: "crash-recovery",
    summary:
      "A deploy, an OOM, a node draining - the process disappears without getting to finish what it was writing. Restart correctness is the property that decides whether that is a non-event or a silent corruption, and it is close to unobservable from the outside: a tool that resumes two blocks early looks exactly like one that resumed correctly, until an aggregate is compared against ground truth.",
    method:
      "The tool indexes a fixed range and is sent SIGKILL - no chance to flush, no shutdown hook - partway through, then started again against the same database with no other change. This is done at three different moments, one of them chosen to land while a batch is being committed. The final data is compared against ground truth, and the tool's own progress marker against where it actually resumed from.",
    checks: [
      {
        id: "resumes",
        label: "catches up again after the process crashes",
        failing: "Stops indexing: never catches up after the process crashes",
        detail:
          "The restarted process continues from its own recorded position rather than starting over or refusing to start. A tool that re-indexes the range from scratch passes this check - it is correct, just expensive - and the cost shows up as re-indexed blocks in the measures below.",
      },
      {
        id: "no-gap",
        label: "leaves no gap in the data where it crashed",
        failing: "Missing data: a gap in the data around the moment it crashed",
        detail:
          "Every event in the range is present afterwards. The blocks around the kill are the ones to watch: a tool that advances its checkpoint before the rows it covers are durable loses exactly the batch it was holding, and nothing later will go back for it.",
      },
      {
        id: "no-double-apply",
        label: "counts nothing twice after a crash",
        failing: "Wrong balances: some transfers counted twice after a crash",
        detail:
          "Aggregated entities match ground truth exactly. This is where a checkpoint that is behind the data bites: replaying blocks that were already written is harmless for an insert and wrong for a balance, and only a scenario that kills the process mid-commit will show it.",
      },
      {
        id: "atomic-batch",
        label: "never shows half-written data during a crash",
        failing: "Inconsistent reads: queries during a crash see a half-written update",
        detail:
          "The database is read immediately after the kill, before the restart. Either the batch is entirely there or entirely absent - a partial batch visible to a reader means anything querying the indexer during a crash gets an inconsistent answer.",
      },
    ],
    measures: [
      {
        id: "reindexed-blocks",
        label: "blocks re-indexed",
        unit: "blocks",
        detail:
          "How far back the tool resumed from, past the last block it had written. Small is efficient, zero is suspicious, and large means every deploy costs real time.",
      },
    ],
  },
  {
    id: "graceful-shutdown",
    title: "The indexer is asked to stop",
    group: "crash-recovery",
    summary:
      "The ordinary case, and the one most likely to be assumed rather than tested: SIGTERM, the signal every orchestrator sends before it kills. A tool that treats it as an abort is doing the crash path on every deploy - which is fine if the crash path is sound, and a slow leak of duplicated aggregates if it is not.",
    method:
      "The tool is sent SIGTERM while indexing, and given fifteen seconds. What it does with them, its exit code, and the state it leaves behind are recorded, then it is restarted and the range finished.",
    checks: [
      {
        id: "exits-clean",
        label: "shuts down within 15 seconds when asked",
        failing: "Slow deploys: ignores the shutdown signal for over 15 seconds and gets force-killed",
        detail:
          "The process exits zero without needing SIGKILL. A tool that ignores SIGTERM entirely is killed by its orchestrator every time, so its real shutdown path is the crash path above.",
      },
      {
        id: "flushes",
        label: "leaves correct data behind when it stops",
        failing: "Wrong data: bad rows left by a clean shutdown are still there after the restart",
        detail:
          "What is in the database after the stop matches the chain: no duplicated rows, no amounts that were never on the chain, no balances left half-applied. This is the state the next start reads and builds on, so whatever is wrong here is wrong from then on - a restart continues from it rather than rechecking it, and the error is still there weeks later with nothing in any log to say where it came from.",
      },
    ],
  },

  // ── Reorgs ───────────────────────────────────────────────────────────
  {
    id: "reorg-cases",
    title: "The chain rewrites itself",
    group: "reorgs",
    summary:
      "Every indexer claims to handle reorgs, and a one-block reorg where an event's value changes is genuinely easy. The cases that separate tools are the ones that are hard to arrange on a real chain and therefore rarely tested: a reorg that removes an event rather than changing it, a reorg deeper than the tool's unfinalised window, a reorg that happens while the tool is offline, and a second reorg arriving while the first is still being unwound. Each is one check below, because a tool can pass any of them and fail the rest.",
    method:
      "The tool tracks the head of the mock chain while the chain is rewritten to order. Each case rewrites a stated depth, either replacing the events in those blocks with different ones or dropping them entirely, and then the chain is advanced past the rewrite and left alone until the tool has caught up. The data is compared against the chain as it finally stands - the check is not that the tool noticed, it is that what it holds is what is on the chain.",
    checks: [
      {
        id: "shallow",
        label: "handles the chain replacing its latest block",
        failing: "Stale data: keeps an event after the chain replaced its block",
        detail:
          "The head block is replaced with one carrying different transfer amounts. Afterwards the stored amounts are the new ones. The baseline case: a tool that fails here has no reorg handling at all.",
      },
      {
        id: "shortening",
        label: "handles the chain switching to a shorter fork",
        failing: "Stale data: keeps blocks from a fork the chain abandoned for a shorter one",
        detail:
          "Six blocks are replaced by three, so the canonical chain is shorter than the one the tool has already stored and its head has to move backwards. An indexer that only ever moves forward - overwriting each block as it reads it, never deleting - handles every other reorg on this page and silently keeps three blocks' worth of rows that are on no chain at all.",
      },
      {
        id: "removes-event",
        label: "removes an event the chain dropped",
        failing: "Stale data: keeps an event the chain removed",
        detail:
          "The replacement blocks carry no logs. The rows for the discarded events must be gone, and any aggregate they contributed to must be back to what it was. This is the case an upsert-shaped rollback fails silently: writing the new state over the old works when there is new state, and does nothing at all when the event simply stopped existing.",
      },
      {
        id: "fills-empty-block",
        label: "picks up events a reorg puts into blocks it read as empty",
        failing: "Missing data: skips events a reorg put into blocks it had read as empty",
        detail:
          "Three blocks the tool has already read, holding none of its events, are replaced by three that hold some. A tool that keeps the hashes of only the blocks it got logs for has nothing stored at those heights to disagree with the new branch, so the reorg passes it by, and the events in the new blocks are never asked for.",
      },
      {
        id: "deep",
        label: "stops, rather than carrying on, after a rewrite deeper than it can undo",
        failing: "Wrong data: carries on after a chain rewrite deeper than it can undo, instead of stopping",
        detail:
          "Eighty blocks are rewritten - past the unfinalised window of every tool here, Ponder's sixty-five being the deepest - and this case runs last, because a tool that answers it by refusing leaves a database holding rows the chain no longer has, from blocks it had already called final. That is correct behaviour and it is also not a state to measure anything else in: run before the backfill case, it failed that one too, on the same rows. Handling it correctly is one thing; the check is that the tool either handles it or stops and says so. Stopping means writing nothing more on top of rows it cannot undo: exiting counts, and so does staying up and refusing every new block, which is what Ponder and the Squid SDK do. Carrying on with data it can no longer reconcile is the failing outcome. The depth is not arbitrary: at sixty this check was inside Ponder's rollback window, so the question it exists to ask was never put to the tool most likely to fail it.",
      },
      {
        id: "while-down",
        label: "catches a chain rewrite that happened while it was offline",
        failing: "Stale data: misses a chain rewrite that happened while it was offline",
        detail:
          "The tool is stopped, the chain is rewritten beneath it, and it is started again. Nothing announced the reorg - the tool has to notice that the block it last recorded is no longer on the chain, by checking the hash rather than the height. A tool that resumes from its stored block number without verifying it continues from a fork that no longer exists.",
      },
      {
        id: "storm",
        label: "keeps up with several chain rewrites in a row",
        failing: "Wrong data: loses track when the chain rewrites several times in a row",
        detail:
          "Three reorgs in twelve seconds, the second landing while the first is still being rolled back. The end state has to match the chain. This is where reorg handling that assumes it runs to completion - a rollback that is not itself atomic - leaves a mixture of two branches.",
      },
      {
        id: "during-backfill",
        label: "catches a chain rewrite in blocks it is still syncing",
        failing: "Stale data: misses a chain rewrite in blocks it was still syncing",
        detail:
          "The chain is rewritten at a height the tool has already indexed but has not yet caught up to, so the reorg is behind the head it is working towards. A tool that only checks for reorgs at the head walks straight past it. The rewrite sits 60 blocks below the new head, inside every tool's default rewrite window (Ponder's is the smallest, at 65 on this chain); one deeper than a tool is configured to undo is a setting, not a defect.",
      },
    ],
    measures: [
      {
        id: "reorg-recovery-seconds",
        label: "time to reconcile",
        unit: "s",
        detail:
          "Seconds from the chain being rewritten to the database matching it again, averaged over the cases the tool got right. A tool that is correct in a minute and one that is correct in ten seconds both pass; an operator serving queries off the database cares which.",
      },
    ],
  },

  // ── RPC faults ───────────────────────────────────────────────────────
  {
    id: "rpc-outage",
    title: "The node stops answering",
    group: "rpc-faults",
    summary:
      "Providers rate limit, time out, return 502s from a load balancer, and occasionally accept a request and never answer it. None of that is exceptional and all of it is temporary, so the only acceptable response is to retry and carry on. The failure modes worth finding are the two extremes: a tool that exits on the first error, and a tool that retries so eagerly it is indistinguishable from an attack on the provider that is already struggling.",
    method:
      "While the tool indexes, the mock chain is made to fail in four ways in turn, thirty seconds each: JSON-RPC errors, HTTP 429 with a rate-limit body, HTTP 502, and accepting requests without ever answering them. The endpoint counts what arrives during each, so a retry policy can be seen rather than assumed. Then it heals, and the range is finished and verified.",
    checks: [
      {
        id: "survives",
        label: "stays up while the RPC node is failing",
        failing: "Stops indexing: crashes when the RPC node errors or times out",
        detail:
          "The process is still running after all four windows. The stall is the one that catches tools out: an error comes back and can be reacted to, while a request that is simply never answered needs a client-side timeout to exist at all.",
      },
      {
        id: "resumes",
        label: "resumes once the RPC node recovers",
        failing: "Stops indexing: does not resume after the RPC node recovers",
        detail:
          "Progress moves again within the scenario's patience of the endpoint healing. A tool that backed off exponentially without a ceiling is technically fine and practically down; how long it took is reported as a measure rather than judged at an arbitrary cut.",
      },
      {
        id: "no-loss",
        label: "loses no data to failed RPC requests",
        failing: "Missing data: rows lost to failed RPC requests",
        detail:
          "The finished range matches ground truth. A range whose request failed has to be retried, not skipped - and a tool that treats an error body as an empty result set records the blocks it never read as blocks that held nothing.",
      },
      {
        id: "backs-off",
        label: "backs off instead of flooding a failing RPC node",
        failing: "Overloads the provider: retries in a tight loop while the RPC node is failing",
        detail:
          "Requests during a fault window stay under twenty times the tool's own healthy rate. Not a correctness property, but the difference between a provider that recovers and one that stays down because every indexer pointed at it is retrying in a tight loop.",
      },
    ],
    measures: [
      {
        id: "resume-seconds",
        label: "time to resume",
        unit: "s",
        detail:
          "Seconds from the endpoint answering again to the tool's progress moving again. This is where a backoff with no ceiling shows up: the tool is not broken, it is just not looking yet.",
      },
    ],
  },
  {
    id: "rpc-chaos",
    title: "Everything wrong at once",
    group: "rpc-faults",
    summary:
      "A provider having a bad hour does not fail every request and then stop. It fails one in ten, in several different ways, while an indexer is in the middle of a backfill - and the retry paths that each work on their own start interacting. This is the scenario that finds an indexer finishing its range hundreds of rows short without ever exiting, logging an error, or noticing.",
    method:
      "For two minutes, one request in eight is broken while the chain keeps producing. The way it breaks changes every ten seconds, through JSON-RPC errors, HTTP 429, HTTP 502, a truncated body, a dropped socket, a block wrongly answered as missing, and getLogs requests that are never answered. The dice are seeded, so a run that finds something can be run again. Then the endpoint is left alone and the tool is given the scenario's full patience to finish the range, which is compared against ground truth.",
    checks: [
      {
        id: "survives",
        label: "stays up through a spell of flaky RPC",
        failing: "Stops indexing: crashes when the RPC provider fails some of its requests",
        detail:
          "The process is still running after two minutes of mixed faults. Every one of them is a condition a provider really produces, none of them lasts, and a tool that exits has turned a provider's bad hour into an outage of its own.",
      },
      {
        id: "catches-up",
        label: "catches up once the RPC provider is healthy again",
        failing: "Stops indexing: never catches up after a spell of flaky RPC",
        detail:
          "The tool reaches the head within the scenario's patience after the faults stop. A tool whose backoff has no ceiling, or that is still retrying a request the endpoint dropped, is indistinguishable from one that is down.",
      },
      {
        id: "no-loss",
        label: "loses no data to flaky RPC",
        failing: "Missing data: rows lost during a spell of flaky RPC",
        detail:
          "Every row the chain holds is in the database. This is the check the scenario exists for: a truncated body and a null block are both answers a careless client reads as \"nothing there\", and a tool that advances its cursor past them finishes looking finished, with holes nothing will come back for.",
      },
      {
        id: "no-duplicates",
        label: "counts nothing twice while retrying",
        failing: "Wrong balances: retried requests count some transfers twice",
        detail:
          "No row appears twice and no balance is off. The mirror of the check above: a request that fails after the node has served it is retried, and a tool that applies what comes back without checking what it already has doubles exactly the range it retried.",
      },
    ],
    measures: [
      {
        id: "faulted-requests",
        label: "requests broken",
        unit: "count",
        detail:
          "How many requests the endpoint broke during the scenario. Reported so a row that passed can be read as \"passed with this much thrown at it\" rather than \"passed\", since the count depends on how hard the tool was working at the time.",
      },
    ],
  },
  {
    id: "rpc-limits",
    title: "The node refuses the question",
    group: "rpc-faults",
    summary:
      "Public endpoints cap what one request may ask for: a block range, a number of results, a response size. The caps differ per provider and are discovered by hitting them. A tool that splits its query and carries on is portable across providers; a tool that does not is pinned to whichever endpoint it was developed against.",
    method:
      "The mock chain enforces a thousand-block ceiling on `eth_getLogs` and refuses any response over ten thousand logs, with the error strings the common providers use. The tool is pointed at it with no configuration hinting at either limit, and the endpoint records the widest range it was asked for.",
    checks: [
      {
        id: "splits-range",
        label: "copes with a provider's block-range limit",
        failing: "Stops indexing: cannot cope with a provider's block-range limit",
        detail:
          "The tool finishes the range, having retried with a smaller one rather than stopping. Configuring the limit up front is not a pass: the point is what happens against a provider whose caps were not known in advance.",
      },
      {
        id: "splits-results",
        label: "copes with a provider's response-size limit",
        failing: "Stops indexing: cannot cope with a provider's response-size limit",
        detail:
          "The same for the result-count cap, which needs a different response - a narrower range for the same span - and is the one more often left unhandled.",
      },
    ],
  },
  {
    id: "rpc-inconsistency",
    title: "The node contradicts itself",
    group: "rpc-faults",
    summary:
      "The failure nobody plans for, because it should not happen and does: a load-balanced endpoint answering from two nodes at different heights, so the head goes backwards; a block hash that was valid a second ago and is not now; the same block served twice. A tool that trusts the endpoint's answers unconditionally will happily record any of it.",
    method:
      "The chain is made to answer from behind for a while - a head lower than one already reported - to serve a block range twice in succession, to answer for the logs of the newest blocks from a replica that has not seen them yet or that is still on a branch a reorg replaced, to leave the blocks inside a range out of its answer, and a hash the tool has already used is reorged out from under a request in flight.",
    checks: [
      {
        id: "head-goes-backwards",
        label: "keeps its data when an RPC node briefly reports an older block",
        failing: "Missing data: deletes rows when an RPC node briefly reports an older block",
        detail:
          "The tool neither crashes nor rewinds its own data on the strength of one lagging answer, and carries on once the head recovers. Treating a lagging replica as a reorg is a real and expensive false positive.",
      },
      {
        id: "duplicate-delivery",
        label: "counts nothing twice when the RPC node sends it twice",
        failing: "Wrong balances: counts a transfer twice when the RPC node sends it twice",
        detail:
          "The same logs arriving a second time produce no second row and no doubled aggregate. Idempotent ingestion, tested by asking for it rather than hoping.",
      },
      {
        id: "missing-block",
        label: "handles a block the RPC node briefly fails to return",
        failing: "Missing data: skips a block the RPC node briefly failed to return",
        detail:
          "Half the block lookups answer null for blocks the chain holds, for twenty seconds, while the logs in them are still served. This is not a rare condition: an endpoint behind a load balancer announces a head from one machine and is asked for it from another that is a second behind, and the honest answer that machine has is null. A tool that reads null as \"no such block\" and moves its cursor past it has a hole in its data that nothing will come back for; a tool that treats it as fatal is down for something that fixes itself.",
      },
      {
        id: "lagging-logs",
        label: "keeps the events an RPC node briefly answers as empty",
        failing: "Missing data: skips events in blocks an RPC node briefly answered as empty",
        detail:
          "For twenty seconds at the head, eth_getLogs is answered by a replica three blocks behind, while the head and every block header come from one that is not. The replica has no error to give for a block it has not seen: it answers the range with the logs it has, which for the newest blocks is none. This is what a load-balanced provider does on a chain that makes blocks faster than its machines agree, and nothing in the response says so - the header the tool reads for the same block does, with a bloom filter that says the block holds logs. A tool that takes the empty answer at its word records those blocks as holding nothing and moves on, and since it believes it has them, it never asks again.",
      },
      {
        id: "split-branch-logs",
        label: "keeps the events an RPC node answers from a branch the chain left",
        failing: "Missing data: skips events in blocks an RPC node answered from the branch a reorg replaced",
        detail:
          "Three empty blocks at the head are replaced by three that carry transfers, and for twenty seconds eth_getLogs is answered by a replica still on the branch that was replaced, while the head and every header come from the branch the chain switched to. The tool never sees the old branch's headers, so there is no stored hash for a reorg check to trip on, and since the old blocks held nothing there is not even a log hash to disagree with the header. The header's bloom filter says those blocks hold logs; a tool that stores the header's hash next to an empty answer has a hole that every later hash comparison agrees with.",
      },
      {
        id: "hole-in-range",
        label: "keeps the events an RPC node leaves out of the middle of a range",
        failing: "Missing data: skips events in blocks an RPC node left out of the middle of a range",
        detail:
          "Blocks arrive four at a time, and for twenty seconds a range answer leaves out the logs of the blocks inside it, while its first and last blocks, every header and every one-block read are right. A provider stitching a range together from backends at different heights answers this way. A tool that checks only the ends of a range, or only the blocks it got logs for, has a hole.",
      },
      {
        id: "stale-hash",
        label: "handles a block being replaced while it asks for it",
        failing: "Stops indexing: crashes when a block it asked for has just been replaced",
        detail:
          "A request against a hash the chain has reorged away comes back an error, not an empty result. The tool has to treat that as a reorg signal; treating it as a failed request and retrying forever is the stall this check finds.",
      },
    ],
  },

  // ── Data fidelity ────────────────────────────────────────────────────
  {
    id: "subscription-stall",
    title: "The subscription goes quiet",
    group: "rpc-faults",
    websocket: true,
    summary:
      "A tool that subscribes to new blocks over a WebSocket hears of them the moment they exist, and has swapped a failure mode it could see for one it cannot. A subscription can stop delivering without the socket closing - a load balancer moves the backend, a node restarts behind a proxy - and the connection stays up, answers pings and carries requests, and simply stops announcing blocks. A tool that relies on the announcements stops following the chain with no error anywhere.",
    method:
      "Asked only of a tool that subscribes: the chain is served over a WebSocket as well as HTTP, and a tool that never calls eth_subscribe is not tested. Once it has caught up, the chain stops announcing new blocks on every subscription, without closing anything, and goes on producing one every two seconds. The tool has two minutes to notice - by polling, by resubscribing, by reconnecting - and catch up while the announcements are still silent. Then the announcements resume, and whatever the tool holds is checked against the chain.",
    checks: [
      {
        id: "notices-quiet-subscription",
        label: "keeps following the chain when its block subscription goes quiet",
        failing: "Stops indexing silently: stops following the chain when its block subscription goes quiet",
        detail:
          "The subscription stops announcing blocks while the socket stays open and every request is still answered. Passing means catching up with a chain that went on producing for the whole time. Tools that do not subscribe are not tested; they poll, and have nothing to go quiet.",
      },
      {
        id: "fills-quiet-gap",
        label: "fills in the blocks it was never told about",
        failing: "Missing data: skips the blocks produced while its block subscription was quiet",
        detail:
          "Once announcements resume, the next one names a head a minute of blocks past the last one the tool heard about. A tool that indexes what it is told about, rather than everything up to it, leaves that minute out. Asked of a tool whether or not it noticed the silence, since a tool that waited it out has the same gap to fill.",
      },
    ],
    measures: [
      {
        id: "stall-catch-up-seconds",
        label: "time to catch up with the subscription silent",
        unit: "s",
        detail:
          "From the moment the announcements stopped to the moment the tool held every block the chain had produced.",
      },
    ],
  },
  {
    id: "awkward-values",
    title: "Legal values that break things",
    group: "data-fidelity",
    summary:
      "Chain data is not the tidy subset a schema was designed around. A token's `symbol()` returns nothing at all; a string field holds a byte Postgres will not store in a text column; a provider emits a log index near the top of an unsigned 32-bit integer. None of these are corrupt data and all of them have stopped an indexer dead - the last one is exactly what ponder-sh/ponder#2373 was opened about. Every check here is a value that must land in the database as itself, or be refused loudly, but never take the process down.",
    method:
      "The mock chain serves a token whose metadata calls answer awkwardly and blocks whose logs carry awkward values, and the case's handlers read that metadata and store it. The database is then read directly: the check is what is in the column, not what the tool logged.",
    checks: [
      {
        id: "null-symbol",
        label: "stores a token with an empty symbol",
        failing: "Missing token data: cannot store a token with an empty symbol",
        detail:
          "`symbol()` returns `0x` - no data, which is what a token that does not implement it does. The row must exist with a null symbol. Decoding empty returndata as an empty string is acceptable; crashing, skipping the row, or storing the literal text \"undefined\" is not.",
      },
      {
        id: "nul-byte",
        label: "stores a token name containing a hidden null character",
        failing: "Missing token data: a hidden null character in a token name fails the write",
        detail:
          "The token's name contains `\\u0000`, which is legal in a Solidity string and which Postgres will not accept in a `text` column. The tool has to store the row, with the character removed or replaced. A row that never arrives is token data missing, and is failed; a project with no token table at all is not tested.",
      },
      {
        id: "second-event",
        label: "indexes both of the events it is configured for",
        failing: "Missing data: silently ignores one of the event types it is configured for",
        detail:
          "Every project in this suite handles two events - the transfers everything else here is about, and a MetadataUpdated the chain emits every twenty-five blocks - and both are stored. A tool that indexes the event it was written around and ignores the other passes every other check on this page, because every other check reads transfers. It is not a hypothetical failure: an earlier revision of this benchmark caught a no-code project doing exactly this, silently, with no error anywhere.",
      },
      {
        id: "huge-log-index",
        label: "stores events with very large log indexes",
        failing: "Missing data: drops events with very large log indexes, which some providers emit",
        detail:
          "Logs with index `0xffffffe2`, as some providers emit for synthetic logs. Storing it in a signed 32-bit column overflows and halts the backfill outright - the failure reported in ponder-sh/ponder#2373. The check is that the range finishes and the index round-trips.",
      },
      {
        id: "max-uint",
        label: "stores the largest possible token amount correctly",
        failing: "Wrong values: corrupts the largest possible token amount (2^256-1)",
        detail:
          "A transfer of 2^256-1. The stored value must equal it exactly. Anything that goes through a double loses precision quietly, which is worse than failing.",
      },
      {
        id: "empty-blocks",
        label: "keeps going through long runs of empty blocks",
        failing: "Stops indexing: stalls on a long run of blocks with no events",
        detail:
          "Five hundred blocks with no logs at all. The tool has to come out the other side: either its own position moves through them, or it holds rows from beyond them. A tool that does neither has stalled on a stretch of chain that asked nothing of it. Both answers count because the benchmark reads position from the rows written for two of these tools, which is the harness's choice rather than theirs.",
      },
    ],
  },

  // ── Head latency ─────────────────────────────────────────────────────
  {
    id: "block-to-row",
    title: "From block to row",
    group: "head-latency",
    websocket: true,
    summary:
      "Backfill throughput says how long a tool takes to catch up once. Head latency says what it is like to live with afterwards: the gap between a block being published and its rows being readable is the staleness of everything built on the indexer. It is a distribution rather than a number - the median is the ordinary experience, and the tail is the one that shows up as a bug report.",
    method:
      "The mock chain publishes a block every two seconds for three minutes, stamping the wall clock as each becomes the head, and announces each one over a WebSocket to any tool that subscribes. Tools that can subscribe to new blocks - Envio, Ponder, the Squid SDK - are given the WebSocket, as anyone running them on a latency-sensitive chain would; the others poll over HTTP, and the difference is part of what is measured. The tool's database records when each transaction committed, and a block's latency is the commit of its rows minus its publication - exact, rather than bracketed by a poll. The distribution is reported rather than an average, because a tool that batches every thirty seconds and one that writes continuously can share a mean while feeling nothing alike. The last half minute repeats the exercise across a reorg, since that is when staleness costs the most.",
    checks: [
      {
        id: "median-under-block-time",
        label: "new data usually shows up within one block",
        failing: "Stale reads: new data usually takes longer than one block to show up",
        detail:
          "Half of all blocks are readable within two seconds of being published. This is the property that lets an application read the indexer instead of the chain.",
      },
      {
        id: "tail-bounded",
        label: "even the slowest 1% of new data shows up within 10 seconds",
        failing: "Stale reads: new data sometimes takes over 10 seconds to show up",
        detail:
          "The tail matters more than the median for anything user-facing. A tool that flushes on a timer has a tail the length of its timer, whatever its median says.",
      },
      {
        id: "keeps-up",
        label: "keeps up with new blocks",
        failing: "Falls behind: cannot keep up with new blocks",
        detail:
          "The gap between the chain head and the tool's position never exceeds five blocks for more than fifteen seconds. A tool that cannot keep up with a two-second block time at the head is only ever catching up.",
      },
      {
        id: "recovers-after-reorg",
        label: "gets back to normal speed after a chain rewrite",
        failing: "Stale reads: stays slow for a long time after a chain rewrite",
        detail:
          "The last four blocks are replaced by a fork one block longer, as a winning fork is. The tool has a minute to write past it, and the next fifteen blocks must then reach the database with a median latency no worse than twice what it managed before, or one block time. Reorg handling that pauses ingestion for a minute is a correctness win and an availability cost, and both belong in the record. Whether the rewrite was undone is not asked here: that is the reorgs column's check, and asking it twice would score one defect twice.",
      },
    ],
    measures: [
      {
        id: "subscribed",
        label: "new blocks by subscription",
        unit: "",
        tag: "WS",
        detail:
          "1 when the tool subscribed to new blocks over the WebSocket it was offered, 0 when it polled. Published beside the median latency as \"WS\", because a subscribed tool hears of a block the moment it exists and a polling one up to an interval later, and the two numbers are not the same kind of number without it.",
      },
      {
        id: "p50-ms",
        label: "median latency",
        unit: "ms",
        detail:
          "Median milliseconds from a block being published to its rows being readable, on a chain answering at once from the same machine.",
      },
      {
        id: "p99-ms",
        label: "99th percentile latency",
        unit: "ms",
        detail: "The tail, over the same run.",
      },
      {
        id: "max-lag-blocks",
        label: "worst lag behind the head",
        unit: "blocks",
        detail: "The largest gap seen between the chain head and the tool's position.",
      },
    ],
  },
  {
    id: "block-to-row-base",
    title: "From block to row, on a replayed Base",
    group: "head-latency",
    websocket: true,
    summary:
      "From block to row asks its question of a chain that answers instantly and holds nothing but the token being indexed. This asks it of a chain that looks like one people index: a minute of Base, five blocks a second, with every transaction and every log it really held, served over a network that charges for what it carries. A tool that reads more than it needs pays for it here, as it would against a real endpoint.",
    method:
      "A minute of Base was recorded at its head - 302 blocks, every transaction and every log, read once the blocks had settled (reliability/record.ts). Once the tool has caught up with an ordinary chain, the mock chain replays the recording on its own schedule, a block every 203ms. The busiest ERC-20 in the recording, USDC, is served under the projects' token address, so the projects index real transfers unchanged; every other contract's logs stay, so a tool that reads a whole block pays for all of them, and every block's logsBloom is rebuilt from the logs it now holds. Every answer is delayed by a fixed 150ms round trip plus its size at 3MB/s, and a block announced over the WebSocket by half the round trip plus its size, so a run costs the same twice and a larger answer always costs more. A block's latency is the commit of its rows minus its publication, over the blocks that hold a transfer.",
    checks: [
      {
        id: "base-tail-bounded",
        label: "even the slowest 1% of a real chain's new data shows up within 10 seconds",
        failing: "Stale reads: on a real chain's traffic, new data sometimes takes over 10 seconds to show up",
        detail:
          "The 99th percentile of the replayed blocks' latency is within ten seconds. The network adds at least a round trip to every block, so this is about what a tool does on top of it: batching, re-reading, or waiting on a timer.",
      },
      {
        id: "base-keeps-up",
        label: "keeps up with a real chain's five blocks a second",
        failing: "Falls behind: cannot keep up with a real chain's block rate over a network",
        detail:
          "The gap between the chain head and the tool's position never exceeds fifty blocks - ten seconds of Base - for more than fifteen seconds. A tool that pays the round trip once per block in sequence cannot keep up with a block every 203ms, however fast it is on its own machine.",
      },
    ],
    measures: [
      {
        id: "base-p50-ms",
        label: "median latency",
        unit: "ms",
        headline: true,
        short: "p50",
        alongside: "base-p99-ms",
        detail:
          "Median milliseconds from a replayed block being published to its rows being readable. Published in the table's head latency column, with the 99th percentile beside it.",
      },
      {
        id: "base-p99-ms",
        label: "99th percentile latency",
        unit: "ms",
        short: "p99",
        detail: "The tail, over the same replay.",
      },
      {
        id: "base-max-lag-blocks",
        label: "worst lag behind the head",
        unit: "blocks",
        detail: "The largest gap seen between the chain head and the tool's position, in Base's 203ms blocks.",
      },
      {
        id: "base-kb-per-block",
        label: "served per block",
        unit: "KB",
        detail:
          "Kilobytes the chain sent the tool per replayed block, answers and announcements together. The network charges for every one of them.",
      },
      {
        id: "base-requests-per-block",
        label: "requests per block",
        unit: "",
        detail: "Requests the tool made per replayed block, over HTTP and the WebSocket.",
      },
      {
        id: "base-calls-per-block",
        label: "calls per block",
        unit: "",
        detail:
          "JSON-RPC calls the tool made per replayed block, a batch counted as the calls in it. What a provider serves, and bills, is the calls; requests per block counts the round trips they took.",
      },
      {
        id: "base-cpu-ms-per-block",
        label: "CPU per block",
        unit: "ms",
        detail:
          "CPU milliseconds the tool used per replayed block: every process the harness started for it, moved into a cgroup of its own before it ran, and every container it started other than its database. Read from the kernel's counters over the replay alone.",
      },
      {
        id: "base-db-cpu-ms-per-block",
        label: "database CPU per block",
        unit: "ms",
        detail: "CPU milliseconds the tool's database container used per replayed block, over the same replay.",
      },
      {
        id: "base-memory-mb",
        label: "peak memory",
        unit: "MB",
        detail:
          "The tool's largest working set over the replay, sampled every half second: what its cgroups held minus the file cache they could give back.",
      },
      {
        id: "base-db-memory-mb",
        label: "database peak memory",
        unit: "MB",
        detail: "Its database container's largest working set over the same replay.",
      },
    ],
  },
];

/** Scenarios in a group, in catalog order. */
export function scenariosIn(group: string): Scenario[] {
  return SCENARIOS.filter((scenario) => scenario.group === group);
}

/** How many claims a scenario makes about a tool. */
export function checkCount(scenario: Scenario): number {
  return scenario.checks.length;
}

// ── What is not measured ───────────────────────────────────────────────

/**
 * Failures worth scoring that the suite does not yet ask about.
 *
 * A score is a claim about a list, so the list is the argument. Publishing it
 * without also publishing what it leaves out invites the reading it cannot
 * support - that a tool scoring 6 of 6 is reliable, rather than that it passed
 * six specific checks. These are the ones already identified as fair game,
 * kept here rather than in an issue tracker so that the page a reader lands on
 * from a score is honest about its own edges, and so that adding one is a
 * matter of moving an entry up into SCENARIOS rather than remembering it.
 *
 * `why` says what the failure costs in production; `how` sketches what the
 * harness would have to do, because a candidate nobody knows how to measure is
 * a wish rather than a backlog item.
 */
export interface Candidate {
  title: string;
  /** Which column it would join, or "new" if it needs one of its own. */
  group: string | "new";
  why: string;
  how: string;
}

export const CANDIDATES: Candidate[] = [
  {
    title: "Determinism across two identical runs",
    group: "data-fidelity",
    why: "A tool that processes several block ranges at once can produce different aggregates on two runs over the same range, and nothing about a single run reveals it. It surfaces later as a database that disagrees with a rebuild of itself, which is the hardest class of bug to argue about with a vendor.",
    how: "Index the same fixed range twice from a clean database and compare the two checksums. Costs a second run per tool and nothing else; this is the cheapest candidate on the list.",
  },
  {
    title: "A handler that throws",
    group: "crash-recovery",
    why: "User code fails - a bad decode, a null where one was not expected, a division by zero on an empty pool. What the tool does then is a design decision that is rarely documented and never the same twice: retry the event, skip it, stop the indexer, or write the row without it. Each is defensible; silently skipping is the one that loses data without saying so.",
    how: "Serve a block whose log decodes to a value the case's handler divides by, and watch what reaches the database and what reaches the exit code.",
  },
  {
    title: "Backpressure when the database is slow",
    group: "crash-recovery",
    why: "A database under load does not fail, it slows down. An indexer that keeps fetching regardless grows its in-memory queue until the process is killed, and the crash then looks like an OOM with no cause. An indexer that throttles gets slower and stays up.",
    how: "Put a proxy in front of Postgres that adds a hundred milliseconds to every statement, index at the head, and record resident memory. The check is that memory stays bounded, not that throughput holds.",
  },
  {
    title: "Crash-loop on poison state",
    group: "crash-recovery",
    why: "The worst outage shape there is: a tool that crashes on something in its own database, restarts, reads it again, and crashes again, forever, with no way through short of wiping and re-indexing.",
    how: "Combine two checks the suite already has - the NUL byte in a string, and the process kill - so the tool restarts into the row it died on, then count restarts before progress moves.",
  },
  {
    title: "Reading the indexer while it is reorging",
    group: "reorgs",
    why: "Correct data eventually is not the same as correct data throughout. An application querying an indexer mid-rollback can see a state that was never on the chain - the old rows deleted and the new ones not yet written - which is a consistency claim most tools have never had to make out loud.",
    how: "Poll the tool's own API, not its tables, across a reorg, and check that every response is a state the chain actually held.",
  },
  {
    title: "Schema change on restart",
    group: "new",
    why: "The everyday operation nobody scores: a column is added and the tool is restarted against a database written by the previous schema. Refusing to start is a fine answer, re-indexing from scratch is a fine answer, and quietly serving a mixture of the two shapes is not.",
    how: "Index a range, change the schema, restart, and record which of the three happens. Needs a second schema per tool, which is why it is a candidate rather than a scenario.",
  },
  {
    title: "Multi-chain skew",
    group: "new",
    why: "Most production indexers read more than one chain, and the interesting failure is one chain stalling: does the other keep going, or does a shared checkpoint hold it back until both are stuck?",
    how: "Serve two mock chains and stall one. Cheap to arrange, and needs a second network in every tool's project - the reason it is not in the first cut.",
  },
  {
    title: "Disk exhaustion",
    group: "new",
    why: "Postgres out of space is a distinct failure from Postgres gone: writes fail while reads succeed, indefinitely, and a tool that treats it as a transient error retries forever without saying anything useful.",
    how: "Cap the database volume and index past it. Harder to make deterministic than the rest of the list, since what fails first depends on the tool's write pattern.",
  },
];
