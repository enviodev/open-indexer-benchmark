// The head-cost table: what each tool uses to keep up with a real chain once
// it has caught up, read from the replayed-Base scenario (block-to-row-base).
//
// Backfill cost is a one-off; this is what an indexer costs every hour it
// runs. Every tool here reads the same generated chain over RPC and the same
// WebSocket, so the rows are on one source - including tools whose backfill
// row reads HyperSync or SQD Network, which the table caption says.
//
// Every figure is per replayed block, so a tool is not charged for the length
// of the replay, and the tool is kept apart from its database. Rows follow
// the reliability table's order, so a tool sits on the same line in both.

/** Measures the table reads, as block-to-row-base publishes them. */
const MEASURES = [
  "base-cpu-ms-per-block",
  "base-db-cpu-ms-per-block",
  "base-memory-mb",
  "base-db-memory-mb",
  "base-calls-per-block",
  "base-kb-per-block",
] as const;

export const HEAD_COST_START = "<!-- HEAD-COST:START -->";
export const HEAD_COST_END = "<!-- HEAD-COST:END -->";

const COLUMNS = [
  "tool",
  "CPU per block, ms<br>indexer",
  "CPU per block, ms<br>database",
  "peak memory, MB<br>indexer",
  "peak memory, MB<br>database",
  "RPC calls<br>per block",
  "received<br>per block, KB",
];

const NO_VALUE = "—";

export interface HeadCostRow {
  /** The tool's display name: rows are ordered and carried by it. */
  name: string;
  /** Tool link, then one cell per figure column. */
  cells: string[];
  /** Why the row has no figures; said under the table. */
  reason?: string;
  carriedOver?: boolean;
}

/**
 * The row for a tool's measures, or null when the replay produced none - a
 * tool that never caught up was never at the head to be measured there.
 */
export function toHeadCostRow(
  tool: { name: string; toolUrl: string },
  measures: Record<string, number>
): HeadCostRow | null {
  if (!MEASURES.some((id) => measures[id] !== undefined)) return null;
  const figure = (id: (typeof MEASURES)[number], digits: number) =>
    measures[id] === undefined ? NO_VALUE : measures[id].toFixed(digits);
  return {
    name: tool.name,
    cells: [
      `[${tool.name}](${tool.toolUrl})`,
      figure("base-cpu-ms-per-block", 1),
      figure("base-db-cpu-ms-per-block", 1),
      figure("base-memory-mb", 0),
      figure("base-db-memory-mb", 0),
      figure("base-calls-per-block", 2),
      figure("base-kb-per-block", 0),
    ],
  };
}

/** A row for a tool the replay measured nothing for, saying why. */
export function unmeasuredHeadCostRow(
  tool: { name: string; toolUrl: string },
  reason: string
): HeadCostRow {
  return {
    name: tool.name,
    cells: [`[${tool.name}](${tool.toolUrl})`, ...COLUMNS.slice(1).map(() => NO_VALUE)],
    reason,
  };
}

/**
 * The table, rows in the order given (the reliability table's tool names);
 * a tool the order does not name goes last.
 */
export function buildHeadCostTable(rows: HeadCostRow[], order: string[]): string {
  if (rows.every((row) => row.reason)) return "_Not measured yet._";
  const rank = (row: HeadCostRow) => {
    const at = order.indexOf(row.name);
    return at === -1 ? order.length : at;
  };
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b));
  const lines = [
    `| ${COLUMNS.join(" | ")} |`,
    `| ${COLUMNS.map((_, i) => (i === 0 ? "---" : "---:")).join(" | ")} |`,
    ...sorted.map((row) => {
      const [tool, ...rest] = row.cells;
      return `| ${[row.carriedOver ? `${tool} ⚠️` : tool, ...rest].join(" | ")} |`;
    }),
  ];
  const notes = [
    ...sorted.filter((r) => r.reason).map((r) => `- **${r.name}** — ${r.reason}`),
    ...sorted
      .filter((r) => r.carriedOver)
      .map((r) => `- **${r.name}** ⚠️ — carried forward from a previous run; the latest run measured nothing for it at the head.`),
  ];
  if (notes.length > 0) lines.push("", ...notes);
  return lines.join("\n");
}

/**
 * Read back a published head-cost table, so a tool whose run produced nothing
 * keeps its last figures. Rows without figures are not read: their reason is
 * rebuilt from the run that has none.
 */
export function parsePublishedHeadCost(markdown: string): HeadCostRow[] {
  const start = markdown.indexOf(HEAD_COST_START);
  const end = markdown.indexOf(HEAD_COST_END);
  if (start === -1 || end === -1 || end < start) return [];
  const rows: HeadCostRow[] = [];
  for (const line of markdown.slice(start + HEAD_COST_START.length, end).split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length !== COLUMNS.length || cells[0] === COLUMNS[0] || /^-+:?$/.test(cells[1])) continue;
    if (cells.slice(1).every((c) => c === NO_VALUE)) continue;
    const tool = cells[0].replace(/\s*⚠️\s*$/, "").trim();
    const name = (tool.match(/^\[([^\]]+)\]/)?.[1] ?? tool).trim();
    rows.push({ name, cells: [tool, ...cells.slice(1)] });
  }
  return rows;
}
