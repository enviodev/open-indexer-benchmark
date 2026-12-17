// The head-cost table: what each tool uses to keep up with a real chain once
// it has caught up, read from the replayed-Base scenario (block-to-row-base).
//
// Backfill cost is a one-off; this is what an indexer costs every hour it
// runs. Every tool here reads the same generated chain over RPC and the same
// WebSocket, so the rows are on one source - including tools whose backfill
// row reads HyperSync or SQD Network, which the table caption says.
//
// Every figure is per replayed block, so a tool is not charged for the length
// of the replay, and the tool is kept apart from its database.

/** Measures the table reads, as block-to-row-base publishes them. */
const MEASURES = [
  "base-cpu-ms-per-block",
  "base-db-cpu-ms-per-block",
  "base-memory-mb",
  "base-db-memory-mb",
  "base-calls-per-block",
  "base-requests-per-block",
  "base-kb-per-block",
] as const;

export const HEAD_COST_START = "<!-- HEAD-COST:START -->";
export const HEAD_COST_END = "<!-- HEAD-COST:END -->";

const COLUMNS = [
  "tool",
  "CPU per block",
  "peak memory",
  "RPC calls per block",
  "requests per block",
  "served per block",
];

const NO_VALUE = "—";

export interface HeadCostRow {
  /** Display name and source, as the reliability table keys its rows. */
  key: string;
  /** Sort key: total CPU per block, cheapest first; unmeasured rows last. */
  cpu: number;
  cells: string[];
  carriedOver?: boolean;
}

function split(total: string, tool: string, database: string | null): string {
  return database === null ? `${total} (database not measured)` : `${total} (${tool} + ${database})`;
}

/**
 * The row for a tool's measures, or null when the replay produced none - a
 * tool that never caught up was never at the head to be measured there.
 */
export function toHeadCostRow(
  tool: { name: string; toolUrl: string; source: string },
  measures: Record<string, number>
): HeadCostRow | null {
  if (!MEASURES.some((id) => measures[id] !== undefined)) return null;
  const cpu = measures["base-cpu-ms-per-block"];
  const dbCpu = measures["base-db-cpu-ms-per-block"];
  const memory = measures["base-memory-mb"];
  const dbMemory = measures["base-db-memory-mb"];
  const ms = (n: number) => `${n.toFixed(1)} ms`;
  const mb = (n: number) => `${Math.round(n)} MB`;
  const number = (id: string, unit = "") =>
    measures[id] === undefined ? NO_VALUE : `${measures[id]}${unit}`;
  return {
    key: `${tool.name}|${tool.source}`,
    cpu: cpu === undefined ? Number.POSITIVE_INFINITY : cpu + (dbCpu ?? 0),
    cells: [
      `[${tool.name}](${tool.toolUrl})`,
      cpu === undefined
        ? NO_VALUE
        : split(ms(cpu + (dbCpu ?? 0)), ms(cpu), dbCpu === undefined ? null : ms(dbCpu)),
      memory === undefined
        ? NO_VALUE
        : split(mb(memory + (dbMemory ?? 0)), mb(memory), dbMemory === undefined ? null : mb(dbMemory)),
      number("base-calls-per-block"),
      number("base-requests-per-block"),
      number("base-kb-per-block", " KB"),
    ],
  };
}

export function buildHeadCostTable(rows: HeadCostRow[]): string {
  if (rows.length === 0) return "_Not measured yet._";
  const sorted = [...rows].sort((a, b) => a.cpu - b.cpu);
  const lines = [
    `| ${COLUMNS.join(" | ")} |`,
    `| ${COLUMNS.map(() => "---").join(" | ")} |`,
    ...sorted.map((row) => {
      const [tool, ...rest] = row.cells;
      return `| ${[row.carriedOver ? `${tool} ⚠️` : tool, ...rest].join(" | ")} |`;
    }),
  ];
  const carried = sorted.filter((r) => r.carriedOver).map((r) => r.key.split("|")[0]);
  if (carried.length > 0) {
    lines.push(
      "",
      `> ⚠️ ${carried.join(", ")} — carried forward from a previous run; ` +
        `the latest run measured nothing for it at the head.`
    );
  }
  return lines.join("\n");
}

/**
 * Read back a published head-cost table, so a tool whose run produced nothing
 * keeps its last figures. The source is not a column - every row is the same
 * generated chain - so rows are keyed by the tool's name and the source the
 * caller says the table is on.
 */
export function parsePublishedHeadCost(markdown: string, source: string): HeadCostRow[] {
  const start = markdown.indexOf(HEAD_COST_START);
  const end = markdown.indexOf(HEAD_COST_END);
  if (start === -1 || end === -1 || end < start) return [];
  const rows: HeadCostRow[] = [];
  for (const line of markdown.slice(start + HEAD_COST_START.length, end).split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < COLUMNS.length || cells[0] === COLUMNS[0] || /^-+$/.test(cells[1])) continue;
    const tool = cells[0].replace(/\s*⚠️\s*$/, "").trim();
    const name = (tool.match(/^\[([^\]]+)\]/)?.[1] ?? tool).trim();
    const cpu = parseFloat(cells[1]);
    rows.push({
      key: `${name}|${source}`,
      cpu: Number.isFinite(cpu) ? cpu : Number.POSITIVE_INFINITY,
      cells: [tool, ...cells.slice(1)],
    });
  }
  return rows;
}
