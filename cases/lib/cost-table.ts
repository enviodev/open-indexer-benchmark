// The running-cost table: what each tool used to index the same fixed range of
// blocks - time, CPU and peak memory for the tool and its database, and every
// request it made to its data source.
//
// The range is a fixed amount of work that every tool runs to the end, so its
// figures are totals for the same job and can be compared row against row. A
// timed window could not do that: each tool gets as far as its speed takes it,
// and the state it holds at the end - what its memory is mostly made of -
// differs with that.
//
// Rows are ordered by the time the range took, fastest first; a tool that did
// not finish goes after every tool that did. Figures are plain numbers in
// columns whose header carries the unit, so a column reads down.

import type { BenchmarkResult, RunCost } from "./result.ts";

export interface CostRow {
  /** Tool name and source, as the speed tables key their rows. */
  key: string;
  /** Whole seconds the range took, as shown; null for a run that did not finish. */
  seconds: number | null;
  /** Tool link, source link, then one cell per remaining column. */
  cells: string[];
  /** Said under the table: a data mismatch, or what was not counted. */
  note?: string;
  /** Re-published from the README because this run measured no cost for it. */
  carriedOver?: boolean;
}

const COLUMNS = [
  "tool",
  "source",
  "data",
  "time",
  "CPU, s<br>indexer",
  "CPU, s<br>database",
  "peak memory, MB<br>indexer",
  "peak memory, MB<br>database",
  "requests to the source",
];

/** Figures align right; names, the data mark and the request list do not. */
const ALIGN = ["---", "---", ":---:", "---:", "---:", "---:", "---:", "---:", "---"];

const NO_VALUE = "—";

function duration(s: number): string {
  if (s < 60) return `${Math.round(s)} s`;
  const minutes = Math.floor(s / 60);
  return `${minutes} min ${String(Math.round(s - minutes * 60)).padStart(2, "0")} s`;
}

function cpuSeconds(n: number | null): string {
  if (n === null) return NO_VALUE;
  return n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(1);
}

function megabytes(bytes: number | null): string {
  return bytes === null ? NO_VALUE : Math.round(bytes / 2 ** 20).toLocaleString("en-US");
}

/**
 * One kind of request per line, count first, most made first. Kinds are never
 * added up: one HyperSync query can cover fifty thousand blocks where one RPC
 * call covers one, so a total would compare nothing.
 */
function requestsCell(cost: RunCost): string {
  const listed = Object.entries(cost.requests)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([what, n]) => `${n.toLocaleString("en-US")} ${what}`);
  if (cost.uncounted) listed.push(`${cost.uncounted}: not counted`);
  return listed.length > 0 ? listed.join("<br>") : "none";
}

function dataCell(result: BenchmarkResult): string {
  if (result.correctness === "ok") return "✅";
  return result.correctness === "mismatch" ? "❌" : "❓";
}

/** The row for a result, or null for one with no cost to show. */
export function toCostRow(result: BenchmarkResult): CostRow | null {
  const cost = result.cost;
  if (!cost || result.unsupported) return null;
  const key = `${result.name}|${result.source}`;
  const head = [`[${result.name}](${result.toolUrl})`, `[${result.source}](${result.sourceUrl})`];
  const notes: string[] = [];
  if (result.correctness !== "ok" && result.correctnessDetail) notes.push(result.correctnessDetail);
  if (cost.uncounted) {
    notes.push(
      `its ${cost.uncounted} address is fixed inside the tool, so its requests could not be counted`
    );
  }
  // A tool that did not finish did part of the job: its figures would sit
  // beside totals for the whole of it, so none are shown.
  if (!cost.completed) {
    return {
      key,
      seconds: null,
      cells: [
        ...head,
        NO_VALUE,
        `over ${Math.round(cost.limitSeconds / 60)} min`,
        ...COLUMNS.slice(4).map(() => NO_VALUE),
      ],
      note: [`did not finish the range in ${Math.round(cost.limitSeconds / 60)} minutes`, ...notes].join("; "),
    };
  }
  const r = cost.resources;
  return {
    key,
    seconds: Math.round(cost.seconds),
    cells: [
      ...head,
      dataCell(result),
      duration(cost.seconds),
      cpuSeconds(r ? r.cpuSeconds.indexer : null),
      cpuSeconds(r ? r.cpuSeconds.database : null),
      megabytes(r ? r.peakMemoryBytes.indexer : null),
      megabytes(r ? r.peakMemoryBytes.database : null),
      requestsCell(cost),
    ],
    ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
  };
}

/** Render the rows fastest first, with unfinished runs after every finished one. */
export function buildCostTable(rows: CostRow[]): string {
  if (rows.length === 0) return "_Not measured yet._";
  const sorted = [...rows].sort(
    (a, b) =>
      (a.seconds ?? Number.POSITIVE_INFINITY) - (b.seconds ?? Number.POSITIVE_INFINITY) ||
      a.key.localeCompare(b.key)
  );
  const lines = [
    `| ${COLUMNS.join(" | ")} |`,
    `| ${ALIGN.join(" | ")} |`,
    ...sorted.map((row) => {
      const [tool, ...rest] = row.cells;
      return `| ${[row.carriedOver ? `${tool} ⚠️` : tool, ...rest].join(" | ")} |`;
    }),
  ];
  const label = (row: CostRow) => row.key.replace("|", " via ");
  const notes = [
    ...sorted.filter((r) => r.note).map((r) => `- **${label(r)}** — ${r.note}`),
    ...sorted
      .filter((r) => r.carriedOver)
      .map((r) => `- **${label(r)}** ⚠️ — carried forward from a previous run; the latest run measured no cost for it.`),
  ];
  if (notes.length > 0) lines.push("", ...notes);
  return lines.join("\n");
}

/** "[HyperSync](https://…)" → "HyperSync"; plain text passes through. */
function linkText(cell: string): string {
  return (cell.match(/^\[([^\]]+)\]/)?.[1] ?? cell).trim();
}

/** "12 min 05 s" or "6 s" → seconds; anything else is a run that did not finish. */
function parseDuration(cell: string): number | null {
  const m = cell.match(/^(?:(\d+) min )?(\d+) s$/);
  return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : null;
}

/**
 * Read back a cost table this module rendered, from the case's BENCHMARK
 * markers - where other cases have their speed table - so a row whose job
 * failed keeps its last published figures rather than vanishing. Cells are
 * kept verbatim; the note under a row is not, and is rebuilt only when the row
 * is measured again.
 */
export function parsePublishedCostTable(markdown: string, benchCase: string): CostRow[] {
  const startMarker = `<!-- BENCHMARK:${benchCase}:START -->`;
  const endMarker = `<!-- BENCHMARK:${benchCase}:END -->`;
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker);
  if (start === -1 || end === -1 || end < start) return [];

  const rows: CostRow[] = [];
  for (const line of markdown.slice(start + startMarker.length, end).split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length !== COLUMNS.length) continue;
    if (cells[0] === COLUMNS[0] || /^:?-+:?$/.test(cells[1])) continue;
    const tool = cells[0].replace(/\s*⚠️\s*$/, "").trim();
    rows.push({
      key: `${linkText(tool)}|${linkText(cells[1])}`,
      seconds: parseDuration(cells[3]),
      cells: [tool, ...cells.slice(1)],
    });
  }
  return rows;
}
