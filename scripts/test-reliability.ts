// Tests reliability scoring and the table it publishes.
//
//   node scripts/test-reliability.ts
//
// Three things are load-bearing here. The catalog, because a check that is
// scored without being explained - or explained without being scored - is a
// number nobody can check. The arithmetic, because every published score is a
// claim about a tool and the way it is reached is the only defence of it. And
// the parser, because a failed reliability job would otherwise delete a tool's
// row from the README, which reads as "no longer measured" rather than "the
// job failed".
//
// It needs no credentials and starts nothing: the observations are written by
// hand, which is the point - the scoring has to be checkable without a run.

import { existsSync, readFileSync } from "node:fs";
import {
  buildHeadCostTable,
  parsePublishedHeadCost,
  toHeadCostRow,
  HEAD_COST_END,
  HEAD_COST_START,
  unmeasuredHeadCostRow,
} from "../reliability/lib/head-cost.ts";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AWAITING_PROJECT,
  PROJECT_DIRS,
  RELIABILITY_TOOLS,
  unaccountedDrivers,
} from "../reliability/lib/tools.ts";
import {
  CANDIDATES,
  GROUPS,
  SCENARIOS,
  checkCount,
  scenariosIn,
} from "../reliability/lib/scenarios.ts";
import {
  measuresOf,
  mergeToolResults,
  NOT_REACHED,
  reached,
  scoreTool,
  tallyRank,
  type ScenarioRun,
  type ToolReliability,
} from "../reliability/lib/score.ts";
import {
  buildReliabilityTable,
  fillUnreportedColumns,
  marked,
  parsePublishedReliability,
  reliabilityRowKey,
  toReliabilityRow,
  unrunRow,
  RELIABILITY_END,
  RELIABILITY_START,
} from "../reliability/lib/table.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The directory a tool's project is in: its own name unless it is measured. */
const projectDir = (tool: string): string =>
  (PROJECT_DIRS as Record<string, string>)[tool] ?? tool;

let failures = 0;

function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    console.log(`ok ${name}`);
    return;
  }
  console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ""}`);
  failures++;
}

// ── The catalog ────────────────────────────────────────────────────────

check(
  "every scenario belongs to a published group",
  SCENARIOS.every((scenario) => GROUPS.some((group) => group.id === scenario.group)),
  SCENARIOS.filter((s) => !GROUPS.some((g) => g.id === s.group)).map((s) => s.id).join(", ")
);
check(
  "every group holds at least one scenario",
  GROUPS.every((group) => SCENARIOS.some((scenario) => scenario.group === group.id)),
  GROUPS.filter((g) => !SCENARIOS.some((s) => s.group === g.id)).map((g) => g.id).join(", ")
);
check(
  "scenario ids are unique",
  new Set(SCENARIOS.map((s) => s.id)).size === SCENARIOS.length
);
check(
  "check ids are unique within a scenario",
  SCENARIOS.every((s) => new Set(s.checks.map((c) => c.id)).size === s.checks.length)
);
// Every check moves a published number by the same amount, so a scenario that
// asks nothing is a column that cannot be scored, and a check nobody would
// argue about is dilution rather than evidence.
check(
  "every scenario asks at least two checks",
  SCENARIOS.every((s) => checkCount(s) >= 2),
  SCENARIOS.map((s) => `${s.id}=${checkCount(s)}`).join(", ")
);
// An anchor is a link target the results table hard-codes, so two of them
// answering to the same name would send half the readers to the wrong section.
check(
  "no scenario id collides with a group id",
  SCENARIOS.every((scenario) => !GROUPS.some((group) => group.id === scenario.id)),
  SCENARIOS.filter((s) => GROUPS.some((g) => g.id === s.id)).map((s) => s.id).join(", ")
);
check(
  "every check explains what a pass means",
  SCENARIOS.every((s) => s.checks.every((c) => c.detail.length > 40 && c.label.length > 0))
);
check(
  "every candidate names a real column, or asks for a new one",
  CANDIDATES.every(
    (candidate) =>
      candidate.group === "new" || GROUPS.some((group) => group.id === candidate.group)
  ),
  CANDIDATES.filter(
    (c) => c.group !== "new" && !GROUPS.some((g) => g.id === c.group)
  ).map((c) => c.title).join(", ")
);
// The backlog is only useful if it stays a backlog: a candidate already built
// would be a page telling readers something is missing when it is not.
check(
  "no candidate duplicates a scenario already in the suite",
  CANDIDATES.every(
    (candidate) =>
      !SCENARIOS.some(
        (scenario) => scenario.title.toLowerCase() === candidate.title.toLowerCase()
      )
  )
);
check(
  "no group publishes two headline measures",
  GROUPS.every(
    (group) =>
      SCENARIOS.filter((s) => s.group === group.id).flatMap((s) =>
        (s.measures ?? []).filter((m) => m.headline)
      ).length <= 1
  )
);

// ── Which tools the suite covers ───────────────────────────────────────
//
// A tool is measured only if the mock chain can serve it and this repository
// holds an implementation of the reliability case for it. Both halves are
// pinned: a registry that claims a tool it has no project for produces a job
// that fails at `pnpm install`, and a to-do entry left behind after the
// project lands hides a row that exists.

check(
  "every registered driver is either run or explained",
  unaccountedDrivers().length === 0,
  unaccountedDrivers().join(", ")
);
/**
 * The file that makes a directory one tool's project.
 *
 * Not always a package.json: a no-code rindexer project is its yaml and
 * nothing else, and a rust one is its crate. Looking for any of the three is
 * what makes this a check that a project exists rather than a check that it is
 * written in TypeScript.
 */
const PROJECT_MARKERS = ["package.json", "rindexer.yaml", "Cargo.toml"];

const hasProject = (directory: string) =>
  PROJECT_MARKERS.some((marker) =>
    existsSync(resolve(ROOT, "reliability", directory, marker))
  );

for (const tool of RELIABILITY_TOOLS) {
  const directory = projectDir(tool);
  check(
    `${tool} has a reliability project to run`,
    hasProject(directory),
    `reliability/${directory} holds none of ${PROJECT_MARKERS.join(", ")}`
  );
  // A parallel run copies this directory for each worker and points the
  // driver at the copy, so a driver reading any other directory would build
  // into the one every worker shares.
  const driverFile = resolve(
    ROOT,
    "cases",
    "lib",
    "drivers",
    `${tool.replace(/-rpc$/, "")}.ts`
  );
  const source = existsSync(driverFile) ? readFileSync(driverFile, "utf8") : "";
  check(
    `${tool}'s driver runs the directory a parallel run copies for it`,
    source.includes(`resolve(config.dir, "${directory}")`),
    `${driverFile} does not resolve config.dir/${directory} - update PROJECT_DIRS in ` +
      `reliability/lib/tools.ts`
  );
}
for (const [tool, reason] of Object.entries(AWAITING_PROJECT)) {
  const directory = projectDir(tool);
  check(
    `${tool} is still waiting on its project`,
    !hasProject(directory),
    `reliability/${directory} exists now - move ${tool} from AWAITING_PROJECT into ` +
      `RELIABILITY_TOOLS in reliability/lib/tools.ts (its note reads "${reason}")`
  );
}

// ── How a failure reads ──
//
// Every failure phrase is "Impact: trigger" - what it costs whoever runs the
// tool, from a short vocabulary a reader learns once, then what set it off.
// The table sets the impact in bold, so a phrase that drifts from the shape
// renders as an unmarked sentence among marked ones.
const IMPACTS = new Set([
  "Missing data",
  "Missing token data",
  "Wrong balances",
  "Wrong data",
  "Wrong values",
  "Stale data",
  "Stale reads",
  "Stops indexing",
  "Stops indexing silently",
  "Inconsistent reads",
  "Slow deploys",
  "Overloads the provider",
  "Falls behind",
]);
{
  const off = SCENARIOS.flatMap((scenario) =>
    scenario.checks
      .filter((check) => {
        const [impact, trigger] = check.failing.split(/: (.*)/s);
        return !IMPACTS.has(impact) || !trigger;
      })
      .map((check) => `${scenario.id}/${check.id}: "${check.failing}"`)
  );
  check(
    "every failure phrase leads with a known impact",
    off.length === 0,
    `${off.join("\n  ")}\n  (an impact is one of: ${[...IMPACTS].join(", ")})`
  );
}

// ── The CI workflow ────────────────────────────────────────────────────
//
// CI runs every tool in one job, apart from head latency (below), and lists
// them in two places: the head-latency matrix, and the comment step, which
// counts how many tools reported against how many were asked. A tool missing from that list would make a run where it failed read
// as complete; one listed that the suite does not run would make every run
// claim a failure.

const WORKFLOW = readFileSync(
  resolve(ROOT, ".github", "workflows", "reliability.yml"),
  "utf8"
);

const workflowTools = (/^ {10}TOOLS: (.+)$/m.exec(WORKFLOW)?.[1] ?? "")
  .trim()
  .split(/\s+/)
  .filter(Boolean)
  .sort();
/** The items of a matrix's `key:` block of `- value` lines, in order. */
function matrixList(key: string): string[] {
  const block = WORKFLOW.split(`\n        ${key}:\n`)[1];
  if (!block) return [];
  const items: string[] = [];
  for (const line of block.split("\n")) {
    const item = /^ {10}- (\S+)$/.exec(line);
    if (!item) break;
    items.push(item[1]);
  }
  return items;
}

// Head latency is measured on a runner per tool, apart from everything else,
// because it is a measurement of time. A tool missing from that matrix has an
// empty head-latency cell; the column left in the main job would be measured
// on a shared machine; and the column missing from both is never measured.
check(
  "every tool the suite measures has a head-latency runner",
  matrixList("tool").join(",") === [...RELIABILITY_TOOLS].sort().join(","),
  `reliability.yml's latency matrix has ${matrixList("tool").join(", ") || "nothing"}, ` +
    `RELIABILITY_TOOLS is ${[...RELIABILITY_TOOLS].sort().join(", ")}`
);
check(
  "head latency is measured apart from the rest, and only there",
  WORKFLOW.includes('"--except-group=head-latency"') &&
    WORKFLOW.includes('"--group=head-latency"')
);

check(
  "the workflow counts every tool the suite measures",
  workflowTools.join(",") === [...RELIABILITY_TOOLS].sort().join(","),
  `reliability.yml lists ${workflowTools.join(", ") || "nothing"}, ` +
    `RELIABILITY_TOOLS is ${[...RELIABILITY_TOOLS].sort().join(", ")}`
);

// ── Scoring ────────────────────────────────────────────────────────────

const pass = { status: "pass" } as const;
const fail = (detail: string) => ({ status: "fail" as const, detail });

/** A tool that passes everything, so a perfect score has a fixture. */
function perfect(name: string): ToolReliability {
  return {
    name,
    toolUrl: "https://example.test",
    source: "RPC",
    sourceUrl: "https://rpc.test",
    runs: SCENARIOS.map((scenario) => ({
      scenario: scenario.id,
      checks: Object.fromEntries(scenario.checks.map((c) => [c.id, pass])),
    })),
  };
}

const ALL_CHECKS = SCENARIOS.reduce((n, s) => n + checkCount(s), 0);
const CRASH_CHECKS = scenariosIn("crash-recovery").reduce((n, s) => n + checkCount(s), 0);

// ── Putting a tool's pieces back together ──────────────────────────────
//
// A tool can arrive in pieces - a suite split by column by hand, or a re-run
// uploaded beside the first. Scoring them as they come would publish a row per
// piece for one tool, each with a fraction of the checks asked - a table that
// reads as several different tools all doing badly.

const shards = GROUPS.map((group) => ({
  ...perfect("Sharded"),
  runs: perfect("Sharded").runs.filter((run) =>
    scenariosIn(group.id).some((scenario) => scenario.id === run.scenario)
  ),
}));
const reassembled = mergeToolResults(shards);
check(
  "a tool measured a column at a time comes back as one row",
  reassembled.length === 1 && scoreTool(reassembled[0]).asked === ALL_CHECKS,
  `${reassembled.length} row(s), ${
    reassembled[0] ? scoreTool(reassembled[0]).asked : 0
  } of ${ALL_CHECKS} checks asked`
);

check(
  "two tools stay two rows",
  mergeToolResults([...shards, perfect("Other")]).length === 2
);

// A shard that ran twice - a re-run of a failed job, uploaded beside the
// first - must not ask the same scenario's checks twice.
const doubled = mergeToolResults([...shards, ...shards]);
check(
  "a scenario measured twice is counted once",
  doubled.length === 1 && scoreTool(doubled[0]).asked === ALL_CHECKS,
  `${doubled[0] ? scoreTool(doubled[0]).asked : 0} of ${ALL_CHECKS} checks asked`
);
// A job cut short prints what it did not reach as placeholders, so a partial
// result is not a flattering one. They are not results: a real one from a
// re-run wins over them, and a column holding only them was not reported.
const cutShort: ToolReliability = {
  ...perfect("Sharded"),
  runs: perfect("Sharded").runs.map((run) => ({
    scenario: run.scenario,
    checks: Object.fromEntries(
      Object.keys(run.checks).map((id) => [id, { status: "na" as const, detail: NOT_REACHED }])
    ),
  })),
};
check(
  "a scenario the job never reached is not a run",
  !cutShort.runs.some(reached) && perfect("Sharded").runs.every(reached)
);
const rerunAfterCutShort = mergeToolResults([cutShort, perfect("Sharded")]);
check(
  "a scenario that ran wins over a placeholder for it",
  rerunAfterCutShort.length === 1 && scoreTool(rerunAfterCutShort[0]).asked === ALL_CHECKS,
  `${rerunAfterCutShort[0] ? scoreTool(rerunAfterCutShort[0]).asked : 0} of ${ALL_CHECKS} checks asked`
);

const flawless = scoreTool(perfect("Perfect"));
check(
  "a tool that passes everything passes every check",
  flawless.passed === ALL_CHECKS && flawless.asked === ALL_CHECKS,
  `${flawless.passed}/${flawless.asked} of ${ALL_CHECKS}`
);

const halfReorgs = perfect("Half");
halfReorgs.runs = halfReorgs.runs.map((run) =>
  run.scenario === "reorg-cases"
    ? {
        ...run,
        checks: {
          ...run.checks,
          // 20 of the scenario's 100 points.
          "removes-event": fail("kept rows for events the chain discarded"),
        },
      }
    : run
);
const half = scoreTool(halfReorgs);
const halfReorgTally = half.groups.find((g) => g.group === "reorgs");
const REORG_CHECKS = scenariosIn("reorgs").reduce((n, s) => n + checkCount(s), 0);
check(
  "a failed check costs exactly one check",
  halfReorgTally?.passed === REORG_CHECKS - 1 && halfReorgTally?.asked === REORG_CHECKS,
  JSON.stringify(halfReorgTally && [halfReorgTally.passed, halfReorgTally.asked])
);
check(
  "and costs exactly one check of the overall, wherever it happened",
  half.passed === ALL_CHECKS - 1 && half.asked === ALL_CHECKS,
  `${half.passed}/${half.asked}`
);

// A question the run could not put must not read as a failure: it leaves both
// sides of the fraction, so the score is over what was actually asked.
const skipped = perfect("Skipped");
skipped.runs = skipped.runs.map((run) =>
  run.scenario === "reorg-cases"
    ? {
        ...run,
        checks: {
          ...run.checks,
          deep: { status: "na", detail: "the tool exited before the deep reorg" },
        },
      }
    : run
);
const skippedReorgs = scoreTool(skipped).groups.find((g) => g.group === "reorgs");
check(
  "an unmeasured check leaves the fraction rather than failing",
  skippedReorgs?.passed === REORG_CHECKS - 1 && skippedReorgs?.asked === REORG_CHECKS - 1,
  JSON.stringify(skippedReorgs && [skippedReorgs.passed, skippedReorgs.asked])
);

const unmeasured = scoreTool({
  ...perfect("Unmeasured"),
  runs: SCENARIOS.filter((s) => s.group !== "head-latency").map((scenario) => ({
    scenario: scenario.id,
    checks: Object.fromEntries(scenario.checks.map((c) => [c.id, pass])),
  })),
});
const headLatency = unmeasured.groups.find((g) => g.group === "head-latency");
check(
  "a group nothing was measured in asks nothing, rather than failing",
  headLatency?.asked === 0 && headLatency?.passed === 0
);
check(
  "and shrinks the overall's denominator instead of its numerator",
  unmeasured.passed === unmeasured.asked && unmeasured.asked < ALL_CHECKS,
  `${unmeasured.passed}/${unmeasured.asked} of ${ALL_CHECKS}`
);

// A tool asked two questions and spared the rest must not outrank one that
// answered forty-three: two out of two is the same share and a far smaller
// claim, and a table sorted the other way ranks how much each tool was asked.
{
  const partialRun = scoreTool({
    ...perfect("Sparse"),
    runs: [
      {
        scenario: "reorg-cases",
        checks: { shallow: pass, "removes-event": pass },
      },
    ],
  });
  const [sparsePassed, sparseShare] = tallyRank(partialRun);
  const [flawlessPassed, flawlessShare] = tallyRank(flawless);
  check(
    "a perfect run over two checks ties on share and sorts below on count",
    sparseShare === flawlessShare && flawlessPassed > sparsePassed,
    `${partialRun.passed}/${partialRun.asked} vs ${flawless.passed}/${flawless.asked}`
  );
}

// Same count, different denominators: the one asked less sorts first, because
// it failed nothing while the other failed something.
{
  const [, thoroughShare] = tallyRank({ passed: 10, asked: 12 });
  const [, spotlessShare] = tallyRank({ passed: 10, asked: 10 });
  check("a tie on count is broken by the share", spotlessShare > thoroughShare);
  const [nothingPassed, nothingShare] = tallyRank({ passed: 0, asked: 0 });
  check(
    "and a tool nothing was asked of sorts last rather than first",
    nothingPassed === 0 && nothingShare === -1
  );
}

// ── The table ──────────────────────────────────────────────────────────

const crashed: ToolReliability = {
  name: "Example Indexer",
  toolUrl: "https://example.test",
  source: "RPC",
  sourceUrl: "https://rpc.test",
  runs: SCENARIOS.map((scenario): ScenarioRun => {
    const measures: Record<string, number> = {};
    if (scenario.id === "db-restart") {
      measures["manual-restarts"] = 2;
      measures["resume-seconds"] = 41;
    }
    if (scenario.id === "block-to-row") {
      measures["p50-ms"] = 120;
      measures["p99-ms"] = 900;
      measures["max-lag-blocks"] = 3;
    }
    if (scenario.id === "block-to-row-base") {
      measures["base-p50-ms"] = 640;
      measures["base-p99-ms"] = 4_200;
      measures["base-max-lag-blocks"] = 12;
    }
    return {
      scenario: scenario.id,
      checks: Object.fromEntries(
        scenario.checks.map((c) => [
          c.id,
          scenario.group === "crash-recovery"
            ? fail("exited when Postgres went away")
            : pass,
        ])
      ),
      measures,
    };
  }),
};

const rows = [perfect("Perfect Indexer"), crashed].map((tool) => {
  const score = scoreTool(tool);
  return toReliabilityRow(score, measuresOf(score));
});
const table = buildReliabilityTable(rows);
console.log(`\n${table}\n`);

check(
  "the headline restart count reaches the table, bracketed",
  table.includes("(2 restarts)"),
  table
);
check(
  "the replayed chain's median and tail reach the table, named",
  table.includes("(p50 640ms, p99 4.2s)") && !table.includes("120ms"),
  table
);
{
  // The same tool, heard of its blocks by subscription: the cell has to say
  // so, or 180ms reads as the same kind of number as a polled 640ms.
  const subscribed: ToolReliability = {
    ...crashed,
    name: "Subscribed Indexer",
    runs: crashed.runs.map((run) =>
      run.scenario === "block-to-row"
        ? { ...run, measures: { ...run.measures, subscribed: 1 } }
        : run.scenario === "block-to-row-base"
          ? { ...run, measures: { ...run.measures, "base-p50-ms": 180 } }
          : run
    ),
  };
  const score = scoreTool(subscribed);
  const tagged = buildReliabilityTable([toReliabilityRow(score, measuresOf(score))]);
  check(
    "a latency heard by subscription is tagged, and a polled one is not",
    tagged.includes("(p50 180ms, p99 4.2s, WS)") && !table.includes("WS)"),
    tagged
  );
}

{
  // Before the first publish every row is empty, and the block has to say so
  // rather than that nothing failed.
  const empty = buildReliabilityTable(
    [perfect("Unrun Indexer")].map((tool) => {
      const score = scoreTool({ ...tool, runs: [] });
      return toReliabilityRow(score, measuresOf(score));
    })
  );
  check(
    "a table no run has published says so in its summary",
    empty.includes("no results published yet") && !empty.includes("nothing failed"),
    empty
  );
}

{
  // Envio's WebSocket variant has to be its config and one more line, or the
  // head-latency column measures a different project from every other one.
  const read = (name: string) =>
    readFileSync(resolve(import.meta.dirname, "..", "reliability", "envio", name), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"));
  const plain = read("config.yaml");
  const ws = read("config.ws.yaml");
  const without = ws.filter((line) => line.trim() !== "ws: ${ENVIO_RPC_WS}");
  check(
    "Envio's WebSocket config is its plain config with a ws endpoint added",
    without.length === ws.length - 1 && without.join("\n") === plain.join("\n"),
    ws.join("\n")
  );
}
check(
  "every tool's failures sit in one collapsed block, counted on its summary line",
  (table.match(/<details>/g) ?? []).length === 1 &&
    table.includes(
      `<summary>What failed, and what it means for you - ${CRASH_CHECKS} failing checks ` +
        "across 1 tool</summary>\n\n- **Example Indexer**\n  - *crash recovery*\n" +
        "    - **Stops indexing**: never recovers after the database restarts mid-sync\n"
    ),
  table
);
// Nothing below the table is in the way of anything, so nothing is cut.
check(
  "every failure is listed, impact first and in bold",
  scenariosIn("crash-recovery")
    .flatMap((scenario) => scenario.checks.map((check) => check.failing))
    .every((failing) => {
      const [impact, trigger] = failing.split(/: (.*)/s);
      return table.includes(`    - **${impact}**: ${trigger}`);
    }) && !/and \d+ more/.test(table),
  table
);
check(
  "the block is closed with the blank lines GitHub needs to render a list in it",
  /<\/summary>\n\n- [\s\S]*?\n\n<\/details>/.test(table),
  table
);
check(
  "a tool that lost nothing is not in the block",
  !table.includes("**Perfect Indexer**"),
  table
);

// What a run could not ask is not a finding, so it is counted apart from the
// failures and set in italics inside the block.
{
  const partial = scoreTool({
    ...perfect("Partial"),
    runs: perfect("Partial").runs.map((run) =>
      run.scenario === "reorg-cases"
        ? {
            ...run,
            checks: {
              ...run.checks,
              deep: { status: "na" as const, detail: "stopped early" },
              storm: fail("lost track"),
            },
          }
        : run
    ),
  });
  const rendered = buildReliabilityTable([toReliabilityRow(partial, measuresOf(partial))]);
  check(
    "an untested check is listed in italics, and not counted as a failure",
    rendered.includes("1 failing check across 1 tool</summary>") &&
      /    - <i>not tested: .*<\/i>/.test(rendered),
    rendered
  );
}

// A tool nothing ran for has one sentence to say, and a block that opens on
// one sentence is a click that reveals nothing.
{
  const unrun = buildReliabilityTable([
    unrunRow(
      { name: "Unrun", toolUrl: "https://x.test", source: "RPC", sourceUrl: "https://x.test" },
      "not measured yet: no run has published a result"
    ),
  ]);
  check(
    "a tool nothing ran for gets one line beside its name",
    unrun.includes("- **Unrun** - <i>not measured yet: no run has published a result</i>"),
    unrun
  );
}
check(
  "a column passed whole keeps its count beside the tick",
  table.includes(`${CRASH_CHECKS}/${CRASH_CHECKS} ✅`),
  table
);
check(
  "a column below full marks reads as a tally, marked, with its measure",
  table.includes(`**0/${CRASH_CHECKS}** 🔴 (2 restarts)`) &&
    table.includes(`**${ALL_CHECKS - CRASH_CHECKS} / ${ALL_CHECKS}**`),
  table
);
// A table published before failures were marked carries its failing cells
// forward; they gain the mark rather than reading as neither pass nor fail.
check(
  "a carried failing cell gains its mark, and a passing or marked one is left as it is",
  marked("**7/10** (no restarts)") === "**7/10** 🔴 (no restarts)" &&
    marked("**0/7**") === "**0/7** 🔴" &&
    marked("**0/7** 🔴") === "**0/7** 🔴" &&
    marked("11/11 ✅ (2 restarts)") === "11/11 ✅ (2 restarts)" &&
    marked("—") === "—"
);
// A row already being carried when it was published must still say so after a
// round trip, or the next run republishes a stale result as a fresh one.
const carriedTable = buildReliabilityTable([
  { ...toReliabilityRow(scoreTool(perfect("Stale")), {}), carriedOver: true },
]);
const carriedBack = parsePublishedReliability(
  `${RELIABILITY_START}\n${carriedTable}\n${RELIABILITY_END}`
);
check(
  "a carried row still says it was carried after a round trip",
  carriedBack[0]?.carriedOver === true,
  JSON.stringify(carriedBack[0]?.carriedOver)
);
check(
  "and re-rendering it keeps the stale mark",
  buildReliabilityTable(carriedBack).includes("⚠️"),
  buildReliabilityTable(carriedBack)
);

{
  // One column's job failed: the rest of the tool is fresh, and the missing
  // column is the last published cell rather than a dash.
  const lastPublished = parsePublishedReliability(
    `${RELIABILITY_START}\n${buildReliabilityTable([
      toReliabilityRow(scoreTool(perfect("Partial")), {}),
    ])}\n${RELIABILITY_END}`
  )[0];
  const crashOnly = perfect("Partial");
  crashOnly.runs = crashOnly.runs.filter((run) =>
    scenariosIn("crash-recovery").some((scenario) => scenario.id === run.scenario)
  );
  const partial = toReliabilityRow(scoreTool(crashOnly), {});
  const filled = fillUnreportedColumns(partial, lastPublished, new Set(["crash-recovery"]));
  const reorgCells = filled.cells["reorgs"];
  check(
    "a column the run did not report keeps its last published cell, marked",
    reorgCells.endsWith("⚠️") &&
      !reorgCells.includes("—") &&
      filled.overall.asked === ALL_CHECKS &&
      filled.overall.passed === ALL_CHECKS,
    JSON.stringify([filled.cells, filled.overall])
  );
  const reached = fillUnreportedColumns(
    partial,
    lastPublished,
    new Set(GROUPS.map((group) => group.id))
  );
  check(
    "and a column the run reached but could not measure stays a dash",
    reached.cells["reorgs"] === "—" && reached.overall.asked === CRASH_CHECKS,
    JSON.stringify(reached.cells)
  );
}

check(
  "every column heading links to its own section",
  GROUPS.every((group) => table.includes(`[${group.title}](./reliability/README.md#${group.id})`)),
  table
);
check(
  "the stronger tool sorts first",
  table.indexOf("Perfect Indexer") < table.indexOf("Example Indexer")
);

// ── Reading it back ────────────────────────────────────────────────────

const published = `# Results\n\n${RELIABILITY_START}\n${table}\n${RELIABILITY_END}\n`;
const parsed = parsePublishedReliability(published);
check("every published row is recovered", parsed.length === rows.length, String(parsed.length));
check(
  "rows are recovered by tool and source together",
  new Set(parsed.map(reliabilityRowKey)).size === rows.length
);
const recovered = parsed.find((row) => row.name === "Example Indexer")?.overall;
check(
  "the recovered overall matches what was published",
  recovered?.passed === ALL_CHECKS - CRASH_CHECKS && recovered?.asked === ALL_CHECKS,
  JSON.stringify(parsed.map((r) => [r.name, r.overall]))
);
check(
  "recovered cells survive verbatim",
  parsed.every((row) =>
    GROUPS.every((group) => (row.cells[group.id] ?? "").trim().length > 0)
  ),
  JSON.stringify(parsed[0]?.cells)
);
check(
  "note references are not carried into the next table",
  parsed.every((row) => !/\(\d/.test(row.overallCell)),
  JSON.stringify(parsed.map((r) => r.overallCell))
);

// A carried row re-renders without losing its numbers, which is the whole
// reason the parser exists.
const carried = buildReliabilityTable(parsed.map((row) => ({ ...row, carriedOver: true })));
check("a carried row is marked as stale", carried.includes("⚠️"), carried);
check("and keeps its published scores", carried.includes("640ms"), carried);

// ── The page a score links to ──────────────────────────────────────────
//
// The scenario page is generated from the same catalog the scores come from,
// which is only worth anything if the committed copy is the one the catalog
// currently produces. A stale page is a table of numbers pointing at
// explanations that are no longer true of them.
const { DOC_PATH, doc } = await import("./build-reliability-doc.ts");
const committed = existsSync(DOC_PATH) ? readFileSync(DOC_PATH, "utf8") : "";
check(
  "the committed scenario page matches the catalog",
  committed === doc,
  "run `node scripts/build-reliability-doc.ts` and commit the result"
);
check(
  "every group and scenario has an anchor on the page",
  [...GROUPS.map((g) => g.id), ...SCENARIOS.map((s) => s.id)].every((id) =>
    doc.includes(`<a id="${id}"></a>`)
  )
);

// ── Cost at the head ───────────────────────────────────────────────────

{
  const tool = { name: "Envio Indexer", toolUrl: "https://envio.dev" };
  const measured = toHeadCostRow(tool, {
    "base-p50-ms": 233,
    "base-cpu-ms-per-block": 4.2,
    "base-db-cpu-ms-per-block": 1.3,
    "base-memory-mb": 310,
    "base-db-memory-mb": 90,
    "base-calls-per-block": 2.05,
    "base-requests-per-block": 1.1,
    "base-kb-per-block": 41,
  })!;
  check(
    "a head-cost row gives the tool and its database a column each",
    JSON.stringify(measured) ===
      JSON.stringify({
        name: "Envio Indexer",
        cells: ["[Envio Indexer](https://envio.dev)", "4.2", "1.3", "310", "90", "2.05", "41"],
      }),
    JSON.stringify(measured)
  );
  const ponder = { name: "Ponder", toolUrl: "https://ponder.sh" };
  const noDatabase = toHeadCostRow(ponder, {
    "base-cpu-ms-per-block": 3,
    "base-memory-mb": 200,
    "base-calls-per-block": 1,
  })!;
  check(
    "a figure the meter did not take reads as a dash, never as zero",
    JSON.stringify(noDatabase.cells) ===
      JSON.stringify(["[Ponder](https://ponder.sh)", "3.0", "—", "200", "—", "1.00", "—"]),
    JSON.stringify(noDatabase.cells)
  );
  check(
    "a tool that was never at the head has no figures",
    toHeadCostRow(tool, { "base-p50-ms": 233 }) === null
  );
  const rindexer = unmeasuredHeadCostRow(
    { name: "Rindexer", toolUrl: "https://rindexer.xyz" },
    "no replayed block reached the database"
  );
  const table = buildHeadCostTable(
    [measured, rindexer, noDatabase],
    ["Ponder", "Envio Indexer", "Rindexer"]
  );
  check(
    "the head-cost table follows the given order and says why a row is empty",
    table ===
      [
        "| tool | CPU per block, ms<br>indexer | CPU per block, ms<br>database | peak memory, MB<br>indexer | peak memory, MB<br>database | RPC calls<br>per block | received<br>per block, KB |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        "| [Ponder](https://ponder.sh) | 3.0 | — | 200 | — | 1.00 | — |",
        "| [Envio Indexer](https://envio.dev) | 4.2 | 1.3 | 310 | 90 | 2.05 | 41 |",
        "| [Rindexer](https://rindexer.xyz) | — | — | — | — | — | — |",
        "",
        "- **Rindexer** — no replayed block reached the database",
      ].join("\n"),
    table
  );
  const back = parsePublishedHeadCost(`${HEAD_COST_START}\n${table}\n${HEAD_COST_END}`);
  check(
    "a published head-cost table reads back the rows with figures",
    JSON.stringify(back) === JSON.stringify([noDatabase, measured]),
    JSON.stringify(back)
  );
}

console.log(
  failures === 0 ? "\nAll reliability tests passed." : `\n${failures} failure(s).`
);
process.exit(failures === 0 ? 0 : 1);
