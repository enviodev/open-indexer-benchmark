// Collects the reliability suite's output into the table the README publishes.
//
//   RESULTS_DIR=results node scripts/build-reliability-table.ts
//   UPDATE_README=1 RESULTS_DIR=results node scripts/build-reliability-table.ts
//
// The table is always written to OUT_DIR, which is what the pull request
// comment is assembled from. README.md is only rewritten when UPDATE_README
// says so: a pull request publishes its results as a comment, and only a run
// on main changes what the repository claims.
//
// The same shape as scripts/build-tables.ts, and for the same reasons: read
// the result lines each job emitted, render them with the module the runner
// renders with, and keep the last published row for any tool that produced
// nothing this time - a tool that silently vanishes from a table reads as one
// nobody measures rather than one whose job failed.
//
// What differs is which rows exist at all. The table covers every tool the
// suite intends to measure - every tool reading plain RPC - whether or not it
// has been measured yet, because a row missing from a table reads as a tool
// nobody thought of rather than one whose project is not written. A tool that
// reads a source the benchmark cannot make reorg on demand is a different
// statement and a permanent one, so it is stated once on the scenario page
// rather than as a row of dashes republished forever.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  measuresOf,
  mergeToolResults,
  reached,
  scoreTool,
  type ToolReliability,
} from "../reliability/lib/score.ts";
import {
  buildReliabilityTable,
  fillUnreportedColumns,
  marked,
  parsePublishedReliability,
  reliabilityRowKey,
  sortReliabilityRows,
  toReliabilityRow,
  unrunRow,
  RELIABILITY_END,
  RELIABILITY_START,
  type ReliabilityRow,
} from "../reliability/lib/table.ts";
import { SCENARIOS } from "../reliability/lib/scenarios.ts";
import {
  buildHeadCostTable,
  parsePublishedHeadCost,
  toHeadCostRow,
  unmeasuredHeadCostRow,
  HEAD_COST_END,
  HEAD_COST_START,
  type HeadCostRow,
} from "../reliability/lib/head-cost.ts";
import { AWAITING_PROJECT, RELIABILITY_TOOLS } from "../reliability/lib/tools.ts";
import { TOOLS } from "../cases/lib/drivers/index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = process.env.RESULTS_DIR ?? "results";
const OUT_DIR = process.env.OUT_DIR ?? "/tmp";
const README = resolve(ROOT, "README.md");

const rows: ReliabilityRow[] = [];
const fresh = new Set<string>();

// One directory per uploaded result. CI runs the whole suite in one job, which
// prints a line for every tool after each of its scenarios, so the last line
// for a tool is the one that counts. A tool can still arrive in several pieces
// - a run split by hand, or a re-run uploaded beside the first - and they are
// put back together before anything is scored: a row is a tool, not a job.
const collected: ToolReliability[] = [];
const artifacts = existsSync(RESULTS_DIR) ? readdirSync(RESULTS_DIR).sort() : [];
for (const dir of artifacts) {
  if (!dir.startsWith("reliability-")) continue;
  const file = join(RESULTS_DIR, dir, "reliability-output.txt");
  if (!existsSync(file)) continue;
  const latest = new Map<string, ToolReliability>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith("RELIABILITY_RESULT ")) continue;
    try {
      const result: ToolReliability = JSON.parse(line.slice("RELIABILITY_RESULT ".length));
      latest.set(`${result.name}|${result.source}`, result);
    } catch (err) {
      console.error(`Could not parse a reliability result from ${file}: ${err}`);
    }
  }
  collected.push(...latest.values());
}

const readme = existsSync(README) ? readFileSync(README, "utf8") : "";
const published = parsePublishedReliability(readme);

const headCost: HeadCostRow[] = [];

/** Why the replay has no figures for a tool, from its block-to-row-base run. */
function headCostMissing(result: ToolReliability): string {
  const run = result.runs.find((r) => r.scenario === "block-to-row-base");
  if (!run || !reached(run)) return "the replayed Base did not run for it";
  const detail = Object.values(run.checks).find((outcome) => outcome.status !== "pass");
  return detail && "detail" in detail ? detail.detail : "the replay measured nothing";
}

/** The address of a markdown link cell. */
function linkUrl(cell: string): string {
  return cell.match(/\]\(([^)]+)\)/)?.[1] ?? "";
}
for (const result of mergeToolResults(collected)) {
  const score = scoreTool(result);
  const row = toReliabilityRow(score, measuresOf(score));
  headCost.push(
    toHeadCostRow(result, measuresOf(score)) ??
      unmeasuredHeadCostRow(result, headCostMissing(result))
  );
  // The columns this run reported for the tool: a column is reported when
  // any of its scenarios ran, whatever they could measure. A scenario the job
  // never reached is not one that ran.
  const reported = new Set(
    result.runs
      .filter(reached)
      .map((run) => SCENARIOS.find((s) => s.id === run.scenario)?.group ?? "")
  );
  const prior = published.find(
    (entry) => reliabilityRowKey(entry) === reliabilityRowKey(row) && entry.overall.asked > 0
  );
  rows.push(prior ? fillUnreportedColumns(row, prior, reported) : row);
  fresh.add(reliabilityRowKey(row));
}

/** The rows this run is supposed to publish, by tool and source together. */
const measured = new Map(
  RELIABILITY_TOOLS.map((tool) => [`${TOOLS[tool].name}|${TOOLS[tool].source}`, TOOLS[tool]])
);

// Anything measured before and not this time keeps its last published row.
for (const prior of published) {
  const key = reliabilityRowKey(prior);
  if (fresh.has(key)) continue;
  // Only a real result is worth carrying. A row of dashes is not a stale
  // measurement, it is the absence of one, and its reason is rebuilt from the
  // registry below - so a reason that has since changed is not republished
  // from a table, and a tool that has since stopped being measured does not
  // linger because it was once printed.
  if (prior.overall.asked === 0 || !measured.has(key)) continue;
  rows.push({
    ...prior,
    cells: Object.fromEntries(Object.entries(prior.cells).map(([id, cell]) => [id, marked(cell)])),
    carriedOver: true,
  });
}

// A tool with no row at all - nothing fresh, nothing published - is waiting on
// its first run rather than missing.
for (const [key, presentation] of measured) {
  if (rows.some((row) => reliabilityRowKey(row) === key)) continue;
  rows.push(unrunRow(presentation, "not measured yet: no run has published a result"));
}

for (const [tool, reason] of Object.entries(AWAITING_PROJECT)) {
  rows.push(unrunRow(TOOLS[tool], reason));
}

const table = buildReliabilityTable(rows);
console.log(table);
writeFileSync(join(OUT_DIR, "reliability-table.md"), table);

// What each tool costs at the head, from the replayed-Base scenario, in the
// reliability table's row order. A tool this run measured nothing for keeps
// its last figures; one with none ever gets a row saying why.
const headCostOrder = sortReliabilityRows(rows).map((row) => row.name);
for (const prior of parsePublishedHeadCost(readme)) {
  const at = headCost.findIndex((row) => row.name === prior.name);
  if (at === -1) headCost.push({ ...prior, carriedOver: true });
  else if (headCost[at].reason) headCost[at] = { ...prior, carriedOver: true };
}
for (const row of rows) {
  if (headCost.some((cost) => cost.name === row.name)) continue;
  const reason = row.notes.flatMap((note) => note.unmeasured)[0] ?? "not measured yet";
  headCost.push(unmeasuredHeadCostRow({ name: row.name, toolUrl: linkUrl(row.tool) }, reason));
}
const headCostTable = buildHeadCostTable(headCost, headCostOrder);
console.log(`\n${headCostTable}`);
writeFileSync(join(OUT_DIR, "reliability-head-cost.md"), headCostTable);

// Which tools reported this run, so a comment can say what it actually
// covered rather than leaving a reader to infer it from the dashes.
writeFileSync(
  join(OUT_DIR, "reliability-reported.txt"),
  [...fresh].map((key) => key.split("|")[0]).join("\n")
);

if (process.env.UPDATE_README === "1") {
  if (!readme) {
    console.error("No README.md to update.");
    process.exit(1);
  }
  const start = readme.indexOf(RELIABILITY_START);
  const end = readme.indexOf(RELIABILITY_END);
  if (start === -1 || end === -1) {
    console.error(`No ${RELIABILITY_START} marker in README.md; nothing was written.`);
    process.exit(1);
  }
  let updated = `${readme.slice(0, start + RELIABILITY_START.length)}\n${table}\n${readme.slice(end)}`;
  const costStart = updated.indexOf(HEAD_COST_START);
  const costEnd = updated.indexOf(HEAD_COST_END);
  if (costStart !== -1 && costEnd > costStart) {
    // Written without the carried marks, like the throughput tables.
    const readmeCost = buildHeadCostTable(
      headCost.map((r) => ({ ...r, carriedOver: false })),
      headCostOrder
    );
    updated =
      `${updated.slice(0, costStart + HEAD_COST_START.length)}\n${readmeCost}\n` +
      updated.slice(costEnd);
  }
  writeFileSync(README, updated);
  console.log(`\nWrote the table into ${README}`);
}
