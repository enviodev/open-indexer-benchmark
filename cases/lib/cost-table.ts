// The running-cost table: what each tool used to index the same fixed range of
// blocks - CPU and peak memory, each split into the tool and its database, and
// every request it made to its data source.
//
// A table of its own rather than more columns on the speed table, and taken
// from a run of its own. The speed table's windows are a fixed time, so each
// tool gets as far as its speed takes it, and the state it holds at the end -
// what its memory is mostly made of - differs with that: a fast tool would show
// the memory of a far bigger job. The cost range is a fixed amount of work that
// every tool runs to the end, so its figures are totals for the same job.
//
// Its rows follow the speed table's order and carry no ranking of their own.

import type { BenchmarkResult, RunCost } from "./result.ts";

export interface CostRow {
  /** Matches the speed table's row, by tool name and source. */
  key: string;
  cells: {
    tool: string;
    source: string;
    time: string;
    cpu: string;
    memory: string;
    requests: string;
  };
  /** Re-published from the README because this run measured no cost for it. */
  carriedOver?: boolean;
}

const COLUMNS = ["tool", "source", "time", "CPU", "peak memory", "requests to the data source"];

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

function duration(s: number): string {
  if (s < 60) return `${s.toFixed(0)} s`;
  const minutes = Math.floor(s / 60);
  return `${minutes} min ${Math.round(s - minutes * 60)} s`;
}

function megabytes(bytes: number): string {
  const mb = bytes / 2 ** 20;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function cpuCell(cost: RunCost): string {
  const r = cost.resources;
  if (!r) return NO_VALUE;
  const db = r.cpuSeconds.database;
  return split(
    r.cpuSeconds.indexer + (db ?? 0),
    seconds(r.cpuSeconds.indexer),
    db === null ? null : seconds(db),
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

/**
 * Every request, most made first. Kinds are listed side by side and never
 * added up: one HyperSync query can cover fifty thousand blocks where one RPC
 * call covers one, so a total would compare nothing.
 */
function requestsCell(cost: RunCost): string {
  const listed = Object.entries(cost.requests)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([what, n]) => `${what} ${n.toLocaleString("en-US")}`);
  if (cost.uncounted) listed.push(`${cost.uncounted} not counted`);
  return listed.length > 0 ? listed.join(" · ") : "none";
}

/** The row for a result, or null for one with no cost to show. */
export function toCostRow(result: BenchmarkResult): CostRow | null {
  const cost = result.cost;
  if (!cost || result.unsupported) return null;
  const tool = `[${result.name}](${result.toolUrl})`;
  const source = `[${result.source}](${result.sourceUrl})`;
  // A tool that did not finish did part of the job, and its figures would sit
  // beside totals for the whole of it.
  if (!cost.completed) {
    return {
      key: `${result.name}|${result.source}`,
      cells: {
        tool,
        source,
        time: `did not finish in ${Math.round(cost.limitSeconds / 60)} min`,
        cpu: NO_VALUE,
        memory: NO_VALUE,
        requests: NO_VALUE,
      },
    };
  }
  return {
    key: `${result.name}|${result.source}`,
    cells: {
      tool,
      source,
      time: duration(cost.seconds),
      cpu: cpuCell(cost),
      memory: memoryCell(cost),
      requests: requestsCell(cost),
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
      return `| ${[tool, c.source, c.time, c.cpu, c.memory, c.requests].join(" | ")} |`;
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
        time: cells[2],
        cpu: cells[3],
        memory: cells[4],
        requests: cells[5],
      },
    });
  }
  return rows;
}
