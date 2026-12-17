// The shape a benchmark run reports, and how it renders into a table row.
//
// Kept apart from the runner so the CI jobs that build the tables can turn recorded results
// into tables without importing every driver — and without the process-level
// signal handlers the runner installs to tear down containers.

import type { ResourceUsage } from "./resources.ts";
import { formatBytes, formatRate, type TableRow } from "./table.ts";
import type { Verification } from "./verify.ts";

/** The JSON-RPC traffic a run made, as the case's own endpoint counted it. */
export interface RpcUsage {
  /** Calls, a batch counted as the calls in it. */
  calls: number;
  /** The same calls, by method. */
  methods: Record<string, number>;
  /** HTTP requests that carried a batch. */
  batches: number;
  /** Bytes of response the tool was sent. */
  bytesServed: number;
}

/**
 * What one run cost, measured over the same span its rate was: the rate's
 * events and blocks are repeated here so every figure in a cost row divides by
 * the run it came from, whichever run that was.
 */
export interface RunCost {
  events: number;
  blocks: number;
  /** Null when this machine could not measure it - never a measurement of zero. */
  resources: ResourceUsage | null;
  /** Null when the case does not route the tool's RPC through its endpoint. */
  rpc: RpcUsage | null;
  /**
   * Rows of the aggregated entities when the run ended: the state the tool
   * was holding. Peak memory means little without it - a tool that got through
   * a tenth of the range holds a tenth of the state.
   */
  stateRows: number | null;
}

export interface BenchmarkResult {
  name: string;
  /** Project page for the tool. */
  toolUrl: string;
  /** Chain data source the tool ingested from. */
  source: string;
  sourceUrl: string;
  /** Storage engine the measured size belongs to. */
  storage: string;
  blocksPerSec: number;
  eventsPerSec: number;
  /** Which phase the rate came from. */
  throughputSource: "window" | "range";
  correctness: Verification["status"];
  correctnessDetail: string;
  /** Size of the entity tables the indexer produced. */
  dbSizeBytes: number | null;
  /** Whole-database size, including each indexer's internal bookkeeping. */
  dbTotalBytes: number | null;
  /**
   * The two sizes above are extrapolated from a run that covered part of the
   * range, not measured on a complete database. The table prefixes them with
   * "~" so an estimate is never read as a measurement.
   */
  dbSizeEstimated?: boolean;
  /** Seconds taken to index the verification range, if it completed. */
  rangeSeconds: number | null;
  /** Length of the throughput window that produced the reported rate. */
  windowSeconds: number | null;
  /** Every throughput window run, for transparency about run-to-run spread. */
  windowRuns?: { eventsPerSec: number; blocksPerSec: number; seconds: number; cost?: RunCost }[];
  /**
   * What the run the rate comes from cost, on a case that measures it. Taken
   * from that run and no other, so a row's speed and its cost describe the
   * same minutes.
   */
  cost?: RunCost;
  /**
   * Why the tool cannot express this case. Present only for tools the case
   * declares unsupported — they are never run, so every metric above is zero
   * and must not be read as a measurement.
   */
  unsupported?: string;
}

/** Status marker only; the explanation becomes a note under the table. */
function correctnessCell(result: BenchmarkResult): string {
  if (result.correctness === "ok") return "✅";
  return result.correctness === "mismatch" ? "❌" : "❓";
}

export function toTableRow(result: BenchmarkResult): TableRow {
  const size = formatBytes(result.dbSizeBytes);
  return {
    name: result.name,
    eventsPerSec: result.eventsPerSec,
    ...(result.unsupported ? { unsupported: result.unsupported } : {}),
    cells: {
      tool: `[${result.name}](${result.toolUrl})`,
      source: `[${result.source}](${result.sourceUrl})`,
      blocks: formatRate(result.blocksPerSec),
      events: formatRate(result.eventsPerSec),
      correctness: correctnessCell(result),
      correctnessDetail: result.correctness === "ok" ? "" : result.correctnessDetail,
      dbSize:
        size === "—"
          ? size
          : `${result.storage} ${result.dbSizeEstimated ? "~" : ""}${size}`,
    },
  };
}

/** What a tool is, independent of any run: its row's name, links and storage. */
export type ToolInfo = Pick<BenchmarkResult, "name" | "toolUrl" | "source" | "sourceUrl" | "storage">;

/**
 * The row published for a tool the case declares unsupported. Every metric is
 * zero and `unsupported` is what the table actually renders from, but the row
 * is otherwise shaped exactly like one the tool would have produced had it run.
 * Nothing about the tool is started or constructed to build it.
 */
export function unsupportedResult(tool: ToolInfo, reason: string): BenchmarkResult {
  return {
    ...tool,
    blocksPerSec: 0,
    eventsPerSec: 0,
    throughputSource: "range",
    correctness: "unknown",
    correctnessDetail: reason,
    dbSizeBytes: null,
    dbTotalBytes: null,
    rangeSeconds: null,
    windowSeconds: null,
    unsupported: reason,
  };
}
