// Tests the pull-request run filter.
//
//   node scripts/test-scope.ts
//
// The filter decides what a pull request measures. Over-selecting only costs
// runner time, but under-selecting publishes a green benchmark comment for an
// indexer nobody re-ran — so the cases that widen the scope (case run logic,
// shared driver plumbing, the workflows themselves) are the ones worth pinning.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { INDEXERS as REGISTERED, TOOLS } from "../cases/lib/drivers/index.ts";
import { RINDEXER_VERSION } from "../cases/lib/drivers/rindexer.ts";
import { scenarioSlots, splitGroups } from "./scenario-slots.ts";
import { selectScope } from "./select-scope.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Discovered rather than listed, so a new scenario is covered the moment it
// lands instead of the day someone remembers to add it here.
const CASES = readdirSync(resolve(ROOT, "cases"))
  .filter((d) => existsSync(resolve(ROOT, "cases", d, "run.ts")))
  .sort();
const INDEXERS = [...REGISTERED];



/** The given indexers, in every scenario — what a repo-wide change selects. */
const inEvery = (indexers: string[]) =>
  Object.fromEntries(CASES.map((c) => [c, indexers]));
const EVERYTHING = inEvery(INDEXERS);

let failures = 0;

// The rust rindexer binary is saved by one workflow and restored by another.
// If the two drift apart nothing fails: every scenario quietly spends ten
// minutes compiling its own again.
{
  const cacheOf = (file: string) => {
    const text = readFileSync(resolve(ROOT, ".github", "workflows", file), "utf8");
    const key = text.match(/key: (rindexer-bin-.*)/)?.[1];
    const path = text.match(/path: (.*\/target\/release\/.*)/)?.[1];
    return `${path} ${key}`.replaceAll("matrix.case", "inputs.case");
  };
  const saved = cacheOf("benchmarks.yml");
  const restored = cacheOf("benchmark-case.yml");
  if (saved !== restored || saved.includes("undefined")) {
    console.error(`FAIL rindexer cache: saved as ${saved}, restored as ${restored}`);
    failures++;
  } else {
    console.log("ok   the rindexer binary is restored under the key it is saved under");
  }
  for (const c of CASES) {
    const manifest = resolve(ROOT, "cases", c, "rindexer", "Cargo.toml");
    if (!existsSync(manifest)) continue;
    const text = readFileSync(manifest, "utf8");
    if (!text.includes(`tag = "v${RINDEXER_VERSION}"`)) {
      console.error(`FAIL ${c}: its rindexer crate is not on ${RINDEXER_VERSION}, as the CLI is`);
      failures++;
    }
    const crate = text.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
    if (!crate?.endsWith("indexer")) {
      console.error(`FAIL ${c}: the cached path */release/*indexer does not match "${crate}"`);
      failures++;
    }
  }
}

// The workflow spells its default indexer list out in shell, because the matrix
// is built before any of this code runs. That makes it the one copy the drivers
// registry cannot reach — and an indexer missing from it is not selected away,
// it simply never gets a job, which reads as a scenario that has no such row.
{
  const workflow = readFileSync(
    resolve(ROOT, ".github", "workflows", "benchmarks.yml"),
    "utf8"
  );
  const line = workflow.match(/INDEXERS_JSON='(\[[^']*\])'/);
  if (!line) {
    console.error("FAIL workflow: no default INDEXERS_JSON found in benchmarks.yml");
    failures++;
  } else {
    const listed: string[] = JSON.parse(line[1]);
    const missing = REGISTERED.filter((i) => !listed.includes(i));
    const extra = listed.filter((i) => !REGISTERED.includes(i));
    // A name listed twice is neither missing nor unknown, and it would run the
    // indexer twice and publish its row twice.
    const duplicated = listed.filter((i, at) => listed.indexOf(i) !== at);
    if (missing.length > 0 || extra.length > 0 || duplicated.length > 0) {
      console.error(
        `FAIL workflow: benchmarks.yml's default indexer list disagrees with the ` +
          `drivers registry — missing [${missing.join(", ")}], unknown [${extra.join(", ")}], ` +
          `duplicated [${duplicated.join(", ")}]`
      );
      failures++;
    } else {
      console.log(`ok workflow: all ${REGISTERED.length} indexers get a job`);
    }
  }

  // The scope below diffs against the pull request's base commit, which a
  // shallow clone does not contain. Pinned to the literal 0 rather than an
  // expression: `github.event_name == 'pull_request' && 0 || 1` reads as
  // "full history on a pull request" and evaluates to 1 on every event,
  // because 0 is falsy, so the checkout is shallow and the diff dies on a
  // bad object.
  const depth = workflow.match(/fetch-depth:(.*)/);
  if (depth?.[1].trim() !== "0") {
    console.error(
      `FAIL workflow: the setup job's checkout must be fetch-depth: 0, got ` +
        `${depth ? depth[1].trim() : "no fetch-depth at all"}`
    );
    failures++;
  } else {
    console.log("ok workflow: the scope diff has the base commit to diff against");
  }
}

function check(name: string, changed: string[], expected: Record<string, string[]>) {
  const scope = selectScope(changed, CASES, INDEXERS);
  const actual = JSON.stringify(scope.indexers);
  const want = JSON.stringify(expected);
  if (actual !== want) {
    console.error(`FAIL ${name}\n  expected ${want}\n  actual   ${actual}`);
    failures++;
    return;
  }
  if (JSON.stringify(scope.cases) !== JSON.stringify(Object.keys(expected))) {
    console.error(`FAIL ${name} (case order)\n  cases ${JSON.stringify(scope.cases)}`);
    failures++;
    return;
  }
  // Derived from what the test expects, not from the scope under test — the
  // flag must not be allowed to grade itself.
  const expectFull =
    Object.keys(expected).length === CASES.length &&
    Object.values(expected).every((indexers) => indexers.length === INDEXERS.length);
  if (scope.full !== expectFull) {
    console.error(`FAIL ${name} (full flag)\n  expected ${expectFull}, actual ${scope.full}`);
    failures++;
    return;
  }
  console.log(`ok ${name}`);
}

// The filter carries its own copy of the indexer registry's shape — which
// directory each indexer's projects live in. If they drift, a changed indexer
// silently keeps its stale carried-forward row instead of being re-measured,
// which is the one failure mode the filter must not have. Pin the two
// together: a change in some registered indexer's project directory must
// select that indexer. Scenario by scenario would be stricter, but a scenario
// only some tools implement — Solana — has directories for only those, and an
// absent directory would then be indistinguishable from a stale mapping.
for (const indexer of REGISTERED) {
  const selectable = CASES.some((benchCase) =>
    readdirSync(resolve(ROOT, "cases", benchCase)).some((d) => {
      const picked =
        selectScope([`cases/${benchCase}/${d}/x`], CASES, INDEXERS).indexers[benchCase] ?? [];
      // A proper subset, so the whole-scenario fallback for a directory the
      // filter does not recognize cannot pass for a match.
      return picked.includes(indexer) && picked.length < INDEXERS.length;
    })
  );
  if (!selectable) {
    console.error(
      `FAIL registry: no directory in any scenario selects "${indexer}" — ` +
        `does select-scope.ts's INDEXER_DIRS know about it?`
    );
    failures++;
  }
}
if (failures === 0) console.log(`ok registry: all ${REGISTERED.length} indexers selectable`);

// Same pin for the driver map: every registered indexer must be narrowly
// selected by some driver file that exists on disk. A driver renamed away
// from its registry key falls into the run-everything fallback — safe, but
// this keeps DRIVER_INDEXERS honest instead of letting the fallback paper
// over a stale map forever.
const driverFiles = readdirSync(resolve(ROOT, "cases", "lib", "drivers")).filter((f) =>
  f.endsWith(".ts")
);
let driverFailures = 0;
for (const indexer of REGISTERED) {
  const file = driverFiles.find((f) => {
    const picked =
      selectScope([`cases/lib/drivers/${f}`], CASES, INDEXERS).indexers[CASES[0]] ?? [];
    return picked.includes(indexer) && picked.length < INDEXERS.length;
  });
  if (!file) {
    console.error(
      `FAIL drivers: no file under cases/lib/drivers/ narrowly selects "${indexer}" — ` +
        `does select-scope.ts's DRIVER_INDEXERS know about it?`
    );
    failures++;
    driverFailures++;
  }
}
if (driverFailures === 0) console.log(`ok drivers: all ${REGISTERED.length} indexers driven`);

// And the same pin for the lib modules only some scenarios use. The filter's
// map of which scenarios use cases/lib/rpc-mock.ts is a copy of which case
// configs declare `ethCall`; if a second scenario starts reading contract state
// and the map is not updated, its jobs would sit out a change to the endpoint
// they depend on. Ask the configs directly.
const callCases: string[] = [];
for (const benchCase of CASES) {
  const mod = await import(resolve(ROOT, "cases", benchCase, "case.config.ts"));
  if (mod.caseConfig?.ethCall) callCases.push(benchCase);
}
const mockScope = selectScope(["cases/lib/rpc-mock.ts"], CASES, INDEXERS);
if (JSON.stringify(mockScope.cases) !== JSON.stringify(callCases)) {
  console.error(
    `FAIL lib modules: cases/lib/rpc-mock.ts selects ${JSON.stringify(mockScope.cases)}, ` +
      `but ${JSON.stringify(callCases)} declare ethCall — update LIB_MODULE_CASES ` +
      `in select-scope.ts`
  );
  failures++;
} else {
  console.log(
    `ok lib modules: the call endpoint selects exactly the ${callCases.length} scenario(s) using it`
  );
}

check("one indexer in one scenario", ["cases/erc20-transfer-events/ponder/src/index.ts"], {
  "erc20-transfer-events": ["ponder"],
});

check("envio project directory covers every envio variant", [
  "cases/erc20-transfer-events/envio/config.yaml",
], { "erc20-transfer-events": ["envio", "envio-rpc", "envio-clickhouse"] });

check("sqd project directory covers both sqd variants", [
  "cases/erc20-transfer-events/sqd/src/processor.ts",
], { "erc20-transfer-events": ["sqd", "sqd-rpc"] });

check("rindexer project directory covers both rindexer variants", [
  "cases/erc20-transfer-events/rindexer/rindexer.yaml",
], { "erc20-transfer-events": ["rindexer", "rindexer-hypersync"] });

// Envio Subgraph has no project directory: it runs the Subgraph tool's own
// project, so a change to it has to re-measure all three rows together or the
// comparison stops being like-for-like.
check("the subgraph project covers Graph Node and both Envio Subgraph variants", [
  "cases/erc20-transfer-events/subgraph/src/mapping.ts",
], { "erc20-transfer-events": ["envio-subgraph", "envio-subgraph-rpc", "subgraph"] });

check("scenario run logic runs the whole scenario", ["cases/erc20-transfer-events/run.ts"], {
  "erc20-transfer-events": INDEXERS,
});

check("expected output runs the whole scenario", [
  "cases/erc20-account-balances/expected.json",
], { "erc20-account-balances": INDEXERS });

check("a driver runs its indexer in every scenario", ["cases/lib/drivers/ponder.ts"], inEvery(["ponder"]));

check(
  "the envio driver covers every envio variant",
  ["cases/lib/drivers/envio.ts"],
  inEvery(["envio", "envio-rpc", "envio-clickhouse"])
);

check("the sqd driver covers both sqd variants", ["cases/lib/drivers/sqd.ts"], inEvery(["sqd", "sqd-rpc"]));

check("the rindexer driver covers both rindexer variants", [
  "cases/lib/drivers/rindexer.ts",
], inEvery(["rindexer", "rindexer-hypersync"]));

check(
  "the envio-subgraph driver covers both of its variants",
  ["cases/lib/drivers/envio-subgraph.ts"],
  inEvery(["envio-subgraph", "envio-subgraph-rpc"])
);

check(
  "the shared envio CLI pin covers both Envio Subgraph variants",
  ["cases/lib/envio-subgraph/package.json"],
  inEvery(["envio-subgraph", "envio-subgraph-rpc"])
);

{
  const pinned = JSON.parse(
    readFileSync(resolve(ROOT, "cases/lib/envio-subgraph/package.json"), "utf8")
  ).dependencies.envio as string;
  const url = TOOLS["envio-subgraph"].toolUrl;
  if (!url.includes(`v${pinned}`)) {
    console.error(
      `FAIL envio-subgraph version: TOOLS links ${url}, but ` +
        `cases/lib/envio-subgraph pins envio@${pinned}`
    );
    failures++;
  } else {
    console.log(`ok envio-subgraph version: row links the pinned ${pinned} release`);
  }
}

// Attributing a driver module to no indexer at all would select nothing and
// publish the untouched carried-forward rows as if they had been re-measured.
check("an unattributable driver module runs everything", [
  "cases/lib/drivers/helpers.ts",
], EVERYTHING);

check("shared harness runs everything", ["cases/lib/runner.ts"], EVERYTHING);

check("driver plumbing runs everything", ["cases/lib/drivers/common.ts"], EVERYTHING);

check("workflow changes run everything", [".github/workflows/benchmark-case.yml"], EVERYTHING);

check("docs and local scripts run nothing", [
  "README.md",
  "METHODOLOGY.md",
  "cases/erc20-transfer-events/README.md",
  "cases/erc20-transfer-events/ponder/README.md",
  ".gitignore",
  "sentio-benchmarks-may-2025/results.md",
  "scripts/test-scope.ts",
  "scripts/test-tables.ts",
  "scripts/test-verification.ts",
  "scripts/run-benchmarks.ts",
  "scripts/generate-expected.ts",
], {});

// The inert list is an allowlist, not the default: a file the filter cannot
// place — a root package.json, a new top-level directory — affects every job
// for all it knows, and selecting nothing would ship it to main unexercised.
check("an unrecognized root file runs everything", ["package.json"], EVERYTHING);

check("an unrecognized script runs everything", ["scripts/new-tool.ts"], EVERYTHING);

check("a README-suffixed file is not mistaken for docs", [
  "cases/erc20-transfer-events/ponder/NOT-README.md",
], { "erc20-transfer-events": ["ponder"] });

// These two scripts only ever execute inside the CI pipeline, so a narrowed
// run would ship a change to them to main unexercised.
check("the scope filter itself runs everything", ["scripts/select-scope.ts"], EVERYTHING);

check("the table builder runs everything", ["scripts/build-tables.ts"], EVERYTHING);

check("a file directly under cases/ is presumed shared", ["cases/helper.ts"], EVERYTHING);

check("selections merge across files, in canonical order", [
  "cases/erc20-transfer-events/subquery/schema.graphql",
  "cases/erc20-account-balances/ponder/ponder.config.ts",
  "cases/lib/drivers/envio.ts",
], {
  // The driver change reaches every scenario; the two project-directory
  // changes add one indexer each to their own.
  ...inEvery(["envio", "envio-rpc", "envio-clickhouse"]),
  "erc20-account-balances": ["envio", "envio-rpc", "envio-clickhouse", "ponder"],
  "erc20-transfer-events": ["envio", "envio-rpc", "envio-clickhouse", "subquery"],
});

check("an unknown case directory is ignored", ["cases/erc20-approvals/run.ts"], {});

// The reliability suite runs nothing in the throughput matrix, which is only
// safe while the dependency stays one-way: reliability/ imports the drivers it
// needs from cases/, and nothing in cases/ imports reliability/. The filter
// cannot check a direction for itself, so the pin is here - if a case config,
// a driver or the throughput runner ever reaches into the suite, it is on a
// benchmark job's execution path and a change to it has to re-measure those
// rows.
check("the reliability suite runs no throughput job", [
  "reliability/lib/scenarios.ts",
  "reliability/ponder/ponder.config.ts",
  "reliability/run.ts",
], {});
{
  const reliability = /from\s+"[^"]*(\.\.\/reliability\/|chain-mock)/;
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      if (reliability.test(readFileSync(path, "utf8"))) {
        offenders.push(path.slice(ROOT.length + 1));
      }
    }
  };
  walk(resolve(ROOT, "cases"));
  if (offenders.length > 0) {
    console.error(
      `FAIL reliability isolation: ${offenders.join(", ")} import the reliability ` +
        `suite, so a benchmark job now executes it - remove isReliabilityOnly from ` +
        `select-scope.ts's isInert, or drop the import`
    );
    failures++;
  } else {
    console.log("ok reliability isolation: no benchmark job executes the reliability suite");
  }
}

// The groups a scenario's tools run in decide what is measured beside what, and
// a tool dropped while splitting would silently get no job.
{
  const expect = (name: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) return console.log(`ok ${name}`);
    console.error(`FAIL ${name}: got ${JSON.stringify(actual)}`);
    failures++;
  };
  expect("run groups: ungrouped tools go last, empty groups are left out",
    splitGroups(["ponder", "envio", "sqd"], [["envio"], ["rindexer"]]),
    [["envio"], ["ponder", "sqd"]]);
  expect("run groups: a scenario without any is one group", splitGroups(["a", "b"]), [["a", "b"]]);

  // Every scenario at once is what a push to main runs, so it has to fit.
  const jobs = readFileSync(resolve(ROOT, ".github/workflows/benchmark-round.yml"), "utf8")
    .match(/^  scenario-\d+:/gm)!.length;
  const slots = await scenarioSlots(CASES.map((c) => ({ case: c, indexers: INDEXERS })), jobs);
  for (const c of CASES) {
    expect(`run groups: ${c} runs every tool once`,
      slots.filter((s) => s.case === c).flatMap((s) => s.indexers).sort(), [...INDEXERS].sort());
    const { caseConfig } = await import(resolve(ROOT, "cases", c, "case.config.ts"));
    expect(`run groups: ${c} names registered tools`,
      (caseConfig.runGroups ?? []).flat().filter((i: string) => !INDEXERS.includes(i)), []);
  }
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`);
  process.exit(1);
}
console.log("\nAll scope tests passed");
