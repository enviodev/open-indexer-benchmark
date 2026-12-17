// The running-cost table: what each tool used to produce the rate in the speed
// table above it - CPU, memory, the state it was holding, and its RPC calls.
//
// A table of its own rather than more columns on the speed table. An honest
// cost figure needs its parts - the tool and its database, the calls by method
// - and those do not fit in a cell beside a rate. Its rows follow the speed
// table's order and carry no ranking of their own: speed is what the case
// ranks, and cost is what the speed took.
//
// Every figure is divided by the run it came from: CPU per million events and
// calls per thousand blocks, over the same span as that row's rate. A rate in
// one column and a total from another run in the next would compare nothing.

import type { BenchmarkResult, RunCost } from "./result.ts";

export interface CostRow {
  /** Matches the speed table's row, by tool name and source. */
  key: string;
  cells: {
    tool: string;
    source: string;
    cpu: string;
    memory: string;
    state: string;
    rpc: string;
    methods: string;
  };
  /** Re-published from the README because this run measured no cost for it. */
  carriedOver?: boolean;
}

const COLUMNS = [
  "tool",
  "source",
  "CPU per 1M events",
  "peak memory",
  "state held",
  "RPC calls per 1k blocks",
  "most-called RPC methods",
];

const NO_VALUE = "—";

/** Cells of a figure split between the tool and its database. */
function split(
  total: number,
  indexer: string,
  database: string | null,
  format: (n: number) => string
): string {
  return database === null
    ? `${format(total)} (database not measured)`
    : `${format(total)} (${indexer} + ${database})`;
}

function seconds(n: number): string {
  return n >= 100 ? `${Math.round(n).toLocaleString("en-US")} s` : `${n.toFixed(1)} s`;
}

function megabytes(bytes: number): string {
  const mb = bytes / 2 ** 20;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** 1,204,331 → "1.2M"; small counts are written out. */
function count(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  return n.toLocaleString("en-US");
}

function perThousand(n: number): string {
  if (n === 0) return "0";
  return n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2);
}

function cpuCell(cost: RunCost): string {
  const r = cost.resources;
  if (!r || cost.events <= 0) return NO_VALUE;
  const per = (cpu: number) => (cpu / cost.events) * 1e6;
  const db = r.cpuSeconds.database;
  return split(
    per(r.cpuSeconds.indexer + (db ?? 0)),
    seconds(per(r.cpuSeconds.indexer)),
    db === null ? null : seconds(per(db)),
    seconds
  );
}

function memoryCell(cost: RunCost): string {
  const r = cost.resources;
  if (!r) return NO_VALUE;
  const db = r.peakMemoryBytes.database;
  return split(
    r.peakMemoryBytes.total,
    megabytes(r.peakMemoryBytes.indexer),
    db === null ? null : megabytes(db),
    megabytes
  );
}

function rpcCells(cost: RunCost): { rpc: string; methods: string } {
  if (!cost.rpc || cost.blocks <= 0) return { rpc: NO_VALUE, methods: NO_VALUE };
  const per = (calls: number) => perThousand((calls / cost.blocks) * 1_000);
  const methods = Object.entries(cost.rpc.methods)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([method, calls]) => `${method} ${per(calls)}`)
    .join(", ");
  return { rpc: per(cost.rpc.calls), methods: methods || NO_VALUE };
}

/** The row for a result, or null for one with no cost to show. */
export function toCostRow(result: BenchmarkResult): CostRow | null {
  const cost = result.cost;
  if (!cost || result.unsupported) return null;
  return {
    key: `${result.name}|${result.source}`,
    cells: {
      tool: `[${result.name}](${result.toolUrl})`,
      source: `[${result.source}](${result.sourceUrl})`,
      cpu: cpuCell(cost),
      memory: memoryCell(cost),
      state: cost.stateRows === null ? NO_VALUE : `${count(cost.stateRows)} rows`,
      ...rpcCells(cost),
    },
  };
}

/**
 * Render the rows in the order of `order` - the speed table's row keys, best
 * first - with any row the speed table lacks at the end.
 */
export function buildCostTable(rows: CostRow[], order: string[]): string {
  if (rows.length === 0) return "_No cost measured._";
  const rank = (row: CostRow) => {
    const at = order.indexOf(row.key);
    return at === -1 ? order.length : at;
  };
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b));
  const lines = [
    `| ${COLUMNS.join(" | ")} |`,
    `| ${COLUMNS.map(() => "---").join(" | ")} |`,
    ...sorted.map((row) => {
      const c = row.cells;
      const tool = row.carriedOver ? `${c.tool} ⚠️` : c.tool;
      return `| ${[tool, c.source, c.cpu, c.memory, c.state, c.rpc, c.methods].join(" | ")} |`;
    }),
  ];
  const carried = sorted.filter((r) => r.carriedOver).map((r) => r.key.split("|")[0]);
  if (carried.length > 0) {
    lines.push(
      "",
      `> ⚠️ ${carried.join(", ")} — carried forward from a previous run; ` +
        `the latest run measured no cost for it.`
    );
  }
  return lines.join("\n");
}

/** "[HyperSync](https://…)" → "HyperSync"; plain text passes through. */
function linkText(cell: string): string {
  return (cell.match(/^\[([^\]]+)\]/)?.[1] ?? cell).trim();
}

/**
 * Read back a cost table this module rendered, so a row whose job failed keeps
 * its last published figures rather than vanishing. Cells are kept verbatim.
 */
export function parsePublishedCostTable(markdown: string, benchCase: string): CostRow[] {
  const startMarker = `<!-- COST:${benchCase}:START -->`;
  const endMarker = `<!-- COST:${benchCase}:END -->`;
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker);
  if (start === -1 || end === -1 || end < start) return [];

  const rows: CostRow[] = [];
  for (const line of markdown.slice(start + startMarker.length, end).split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < COLUMNS.length) continue;
    if (cells[0] === COLUMNS[0] || /^-+$/.test(cells[1] ?? "")) continue;
    const tool = cells[0].replace(/\s*⚠️\s*$/, "").trim();
    rows.push({
      key: `${linkText(tool)}|${linkText(cells[1])}`,
      cells: {
        tool,
        source: cells[1],
        cpu: cells[2],
        memory: cells[3],
        state: cells[4],
        rpc: cells[5],
        methods: cells[6],
      },
    });
  }
  return rows;
}
