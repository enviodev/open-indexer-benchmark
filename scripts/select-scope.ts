// Works out which scenario/indexer pairs a pull request actually needs to run.
//
//   CHANGED_FILES="$(git diff --name-only base...head)" node scripts/select-scope.ts
//
// A full run is one job per indexer per scenario — forty-four at the time of
// writing, each up to 45 minutes against shared data endpoints, most of them
// re-measuring code the pull request never touched. On a pull request the run
// is narrowed to what changed:
//
//   cases/<case>/<indexer>/**   that indexer, in that scenario only
//   cases/<case>/<anything>     the whole scenario — the case's run logic
//                               (config, expected output) is shared by every
//                               indexer in it, so every indexer is re-measured
//   cases/lib/drivers/<x>.ts    that indexer, in every scenario
//   cases/lib/rpc-mock.ts       every indexer, but only the scenarios whose
//                               handlers read contract state through it, and
//                               the one that counts RPC calls through it
//   cases/lib/resources.ts,     every indexer, in the scenario that measures
//   cases/lib/cost-table.ts,    running cost
//   cases/lib/source-relay.ts
//   reliability/**              nothing - the reliability suite is a project of
//                               its own, on no throughput job's execution path,
//                               with its own runner and its own CI workflow
//   cases/lib/**                every indexer, every scenario
//   .github/workflows/**        every indexer, every scenario
//   this file, build-tables.ts  every indexer, every scenario — they are the
//                               CI pipeline itself, and their only execution
//                               is in it: a narrowed run would ship them to
//                               main unexercised
//
// Documentation and the known local-only scripts run nothing. Any file the
// filter does not recognize — say a root package.json that does not exist
// today — runs everything: over-running only costs runner time, while
// under-running publishes a stale row as a fresh one. Emits JSON on stdout:
//
//   {"cases":["erc20-transfer-events"],
//    "indexers":{"erc20-transfer-events":["ponder"]},
//    "full":false}
//
// `full` says nothing was narrowed away, so the summary can tell a row that
// was deliberately not re-run apart from one whose job failed.
//
// Note that `main` and workflow_dispatch runs never call this: they publish the
// README table and the table has to hold a full set of results.

/**
 * Indexers whose project directory is not named after them. The Envio Subgraph
 * variants have no directory of their own at all — they run the Subgraph tool's
 * `subgraph/` project unchanged, so a change to it re-runs them too.
 */
export const INDEXER_DIRS: Record<string, string> = {
  "envio-rpc": "envio",
  "envio-clickhouse": "envio",
  "sqd-rpc": "sqd",
  "rindexer-hypersync": "rindexer",
  "envio-subgraph": "subgraph",
  "envio-subgraph-rpc": "subgraph",
};

/**
 * Driver modules under cases/lib/drivers that back more than one indexer.
 * Like INDEXER_DIRS, this duplicates a fact the drivers registry owns;
 * test-scope.ts pins both against the registry so they cannot drift silently.
 */
const DRIVER_INDEXERS: Record<string, string[]> = {
  envio: ["envio", "envio-rpc", "envio-clickhouse"],
  sqd: ["sqd", "sqd-rpc"],
  rindexer: ["rindexer", "rindexer-hypersync"],
  "envio-subgraph": ["envio-subgraph", "envio-subgraph-rpc"],
};

/** Driver modules that are shared plumbing rather than one tool's driver. */
const SHARED_DRIVERS = new Set(["common", "index"]);

/**
 * Modules directly under cases/lib that only some scenarios use, and which
 * scenarios those are. Everything else under lib is harness every scenario runs
 * through, so it selects everything.
 *
 * Like DRIVER_INDEXERS this duplicates a fact the case configs own — which of
 * them declare `ethCall` or `cost` — and test-scope.ts pins the two together,
 * so a second scenario reading contract state cannot leave this map quietly
 * narrowing a run that should have been full.
 */
const LIB_MODULE_CASES: Record<string, string[]> = {
  "rpc-mock": ["erc20-allowance-calls", "usdc-account-balances"],
  resources: ["usdc-account-balances"],
  "cost-table": ["usdc-account-balances"],
  "source-relay": ["usdc-account-balances"],
};

/**
 * Scripts that are part of the CI pipeline itself. Nothing else executes
 * them, so a change to one has to run the pipeline in full.
 */
const PIPELINE_SCRIPTS = new Set([
  "scripts/select-scope.ts",
  "scripts/build-tables.ts",
  "scripts/case-indexers.ts",
]);

/**
 * Scripts that no benchmark job executes: the test scripts (test-scope.ts is
 * run by the setup job itself, so a change to it is exercised before it can
 * matter) and the local runners. Everything else under scripts/ is unknown
 * and runs the full matrix.
 */
const LOCAL_SCRIPTS = new Set([
  "scripts/test-scope.ts",
  "scripts/test-chain-mock.ts",
  "scripts/test-reliability.ts",
  "scripts/test-reliability-harness.ts",
  "scripts/build-reliability-table.ts",
  "scripts/build-reliability-doc.ts",
  "scripts/test-tables.ts",
  "scripts/test-resources.ts",
  "scripts/test-source-relay.ts",
  "scripts/test-aggregate.ts",
  "scripts/test-rpc-mock.ts",
  "scripts/test-verification.ts",
  "scripts/run-benchmarks.ts",
  "scripts/generate-expected.ts",
  "scripts/run-local.ts",
]);

/**
 * The reliability suite, which is a project of its own under reliability/: its
 * own chain, its own indexer projects, its own runner and its own workflow. It
 * reads from cases/ - the drivers know how to start each tool - but nothing in
 * cases/ reads from it, so no throughput job executes a line of it.
 * Re-measuring forty-four throughput rows because a reorg check was reworded
 * would be pure runner time.
 *
 * That is only true while the dependency stays one-way, so test-scope.ts
 * checks the direction rather than trusting this comment.
 */
function isReliabilityOnly(parts: string[]): boolean {
  return parts[0] === "reliability";
}

/** True for a file that cannot change what a benchmark run measures. */
function isInert(file: string, parts: string[]): boolean {
  // Documentation never changes what a run measures, wherever it sits.
  if (parts[parts.length - 1] === "README.md") return true;
  if (isReliabilityOnly(parts)) return true;
  if (file === ".gitignore" || file === "LICENSE" || file === "METHODOLOGY.md") return true;
  // Archived third-party results, kept for reference only.
  if (parts[0] === "sentio-benchmarks-may-2025") return true;
  return LOCAL_SCRIPTS.has(file);
}

export interface Scope {
  cases: string[];
  indexers: Record<string, string[]>;
  /** True when nothing was narrowed away relative to a full run. */
  full: boolean;
}

export function selectScope(
  changedFiles: string[],
  allCases: string[],
  allIndexers: string[]
): Scope {
  const dirOf = (indexer: string) => INDEXER_DIRS[indexer] ?? indexer;
  const selected = new Map<string, Set<string>>(allCases.map((c) => [c, new Set<string>()]));

  const add = (benchCase: string, indexers: string[]) => {
    const set = selected.get(benchCase);
    if (!set) return; // A case directory the workflow does not run.
    for (const indexer of indexers) {
      if (allIndexers.includes(indexer)) set.add(indexer);
    }
  };
  const addEverywhere = (indexers: string[]) => {
    for (const benchCase of allCases) add(benchCase, indexers);
  };

  for (const raw of changedFiles) {
    const file = raw.trim();
    if (!file) continue;

    const parts = file.split("/");

    if (isInert(file, parts)) continue;

    if (file.startsWith(".github/workflows/") || PIPELINE_SCRIPTS.has(file)) {
      addEverywhere(allIndexers);
      continue;
    }

    // A file the filter cannot place — a root config file, a new top-level
    // directory — is presumed to affect every job, the failure mode that only
    // costs runner time. Selecting nothing here would ship it unexercised.
    if (parts[0] !== "cases") {
      addEverywhere(allIndexers);
      continue;
    }

    // A file directly under cases/ belongs to no scenario in particular, so
    // it is presumed shared. None exist today; running everything is the
    // failure mode that only costs runner time.
    if (parts.length === 2) {
      addEverywhere(allIndexers);
      continue;
    }

    if (parts[1] === "lib") {
      // A lib module only some scenarios use is theirs alone; the endpoint that
      // serves contract calls is only ever started by a case that declares one.
      if (parts.length === 3) {
        const used = LIB_MODULE_CASES[parts[2].replace(/\.ts$/, "")];
        if (used) {
          for (const benchCase of used) add(benchCase, allIndexers);
          continue;
        }
      }
      // cases/lib/drivers/<name>.ts drives one tool everywhere; everything
      // else under lib is the harness all of them run through.
      if (parts[2] === "drivers" && parts.length === 4) {
        const module = parts[3].replace(/\.ts$/, "");
        const driven = (DRIVER_INDEXERS[module] ?? [module]).filter((i) =>
          allIndexers.includes(i)
        );
        // A module under drivers/ that names no indexer this run knows about
        // is either shared plumbing or a driver whose file does not match its
        // registry key. Neither can be attributed, so it runs everything
        // rather than silently selecting nothing.
        if (!SHARED_DRIVERS.has(module) && driven.length > 0) {
          addEverywhere(driven);
          continue;
        }
      }
      // The shared envio CLI is not harness: only the Envio Subgraph rows run
      // it, so a pin bump should not re-measure everyone else.
      if (parts[2] === "envio-subgraph") {
        addEverywhere(
          ["envio-subgraph", "envio-subgraph-rpc"].filter((i) =>
            allIndexers.includes(i)
          )
        );
        continue;
      }
      addEverywhere(allIndexers);
      continue;
    }

    const benchCase = parts[1];
    // A file directly inside a project directory is that indexer's; anything
    // else in the case directory is run logic the whole scenario shares.
    const owners =
      parts.length > 3 ? allIndexers.filter((i) => dirOf(i) === parts[2]) : [];
    add(benchCase, owners.length > 0 ? owners : allIndexers);
  }

  const cases = allCases.filter((c) => (selected.get(c)?.size ?? 0) > 0);
  const indexers: Record<string, string[]> = {};
  for (const benchCase of cases) {
    // Keep the canonical order so the matrix and the table read the same way
    // however the diff happened to be ordered.
    indexers[benchCase] = allIndexers.filter((i) => selected.get(benchCase)!.has(i));
  }
  const full =
    cases.length === allCases.length &&
    cases.every((c) => indexers[c].length === allIndexers.length);
  return { cases, indexers, full };
}

if (import.meta.filename === process.argv[1]) {
  const scope = selectScope(
    (process.env.CHANGED_FILES ?? "").split("\n"),
    JSON.parse(process.env.ALL_CASES ?? "[]"),
    JSON.parse(process.env.ALL_INDEXERS ?? "[]")
  );
  console.log(JSON.stringify(scope));
}
