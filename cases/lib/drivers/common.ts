// What every driver has to provide, and the settings they share.

import type { CaseConfig } from "../case.ts";
import { whereClause, type Dialect } from "../checksum.ts";
import { psql } from "../process.ts";
import { resolveEntityTables, type EntityTable, type SqlRunner } from "../verify.ts";

/**
 * How far every port a driver binds is shifted, and what its containers are
 * suffixed with, so several copies of the same tool can run on one machine.
 *
 * Both are unset for the throughput suite and for a reliability run done one
 * scenario at a time, which keeps every port and name exactly as written
 * below. The reliability runner sets them per worker when it runs scenarios
 * side by side (reliability/lib/parallel.ts): each worker gets its own offset,
 * a multiple of a hundred, and the ports below are chosen to differ from each
 * other modulo a hundred, so no two workers - and no two tools - ever ask for
 * the same one.
 */
export const PORT_OFFSET = portOffset(process.env.BENCHMARK_PORT_OFFSET);
export const INSTANCE = process.env.BENCHMARK_INSTANCE ?? "";

function portOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`BENCHMARK_PORT_OFFSET must be a non-negative integer, not "${raw}"`);
  }
  return offset;
}

/** A driver's port, shifted into this worker's range. */
export function port(base: number): number {
  return base + PORT_OFFSET;
}

/** A container name, made this worker's own. */
export function instanceName(name: string): string {
  return INSTANCE ? `${name}-${INSTANCE}` : name;
}

/**
 * Port the indexers that insist on serving an HTTP API are pointed at. Progress
 * is read from PostgreSQL, so nothing here queries it; it exists so an indexer
 * whose API cannot be turned off binds somewhere predictable instead of
 * fighting another service for a default port.
 */
export const BENCHMARK_PORT = port(19_876);

export interface Snapshot {
  /** Blocks indexed past the case's start block. */
  blocks: number;
  events: number;
  /**
   * Rows committed to the scenario's own tables, where the driver can tell
   * that apart from `events`.
   *
   * For most drivers the two are the same reading — `events` is a count of
   * those rows. A driver that reads a progress counter the indexer maintains
   * has to report both, because that counter says how much work was done and
   * not how much of it is durable: it can reach the end of the range while the
   * last batch of rows is still being written, and the run would then be
   * verified against a table that is still filling.
   */
  rows?: number;
}

/** A database a driver's entities can be read from, and how to talk to it. */
export interface EntityStore {
  dialect: Dialect;
  sql: SqlRunner;
}

export interface Driver {
  dbUrl: string;
  /**
   * Where the scenario's entities are verified and sized, when that is not the
   * PostgreSQL database at `dbUrl` — a tool that keeps them in ClickHouse.
   */
  store?: EntityStore;
  /** Install, build and start infrastructure. Not part of the measurement. */
  prepare(): Promise<void>;
  /** Start indexing. The measured window opens when this returns. */
  launch(): Promise<void>;
  snapshot(): Promise<Snapshot | null>;
  /** Stop indexer processes, leaving the database readable. */
  stop(): Promise<void>;
  /** Tear down containers and volumes. */
  cleanup(): Promise<void>;
  /** True once the indexer exited on its own, e.g. on reaching its end block. */
  exited(): boolean;
  /**
   * Send a signal straight to the indexer, returning false when there is
   * nothing running to send it to.
   *
   * Optional, and unused by the throughput runner: it exists for the
   * reliability scenarios that are about how a tool dies - killed outright
   * with no chance to flush, or asked to stop and watched to see whether it
   * does. A driver that cannot express it leaves those checks unmeasured
   * rather than failed.
   */
  signal?(signal: NodeJS.Signals): boolean | Promise<boolean>;
  /**
   * The source this tool reads from that it cannot be pointed at a relay for,
   * so its requests there go uncounted. Its cost row says so rather than
   * showing none.
   */
  uncountedSource?: string;
}

export interface Ctx {
  config: CaseConfig;
  rpcUrl: string;
  endBlock: number;
  /**
   * The same endpoint over a WebSocket, for a driver whose indexer can
   * subscribe to new blocks. Only the reliability suite's head-latency and
   * subscription scenarios pass one; a driver that has nothing to do with it
   * ignores it, and every throughput run leaves it unset.
   */
  wsUrl?: string;
  /**
   * Where to reach HyperSync and SQD Network instead of the real services: the
   * benchmark's counting relays (./source-relay.ts), set for the run a case
   * measures its cost on. A driver whose tool reads that source points it
   * here; one that cannot says so through `uncountedSource`.
   */
  hypersyncUrl?: string;
  sqdGatewayUrl?: string;
}

export type DriverFactory = (ctx: Ctx) => Driver;

/** Rows counted, and the highest block they were seen at. */
export interface Progress {
  events: number;
  block: number;
}

/**
 * Counts indexed events directly in the indexer's own tables.
 *
 * Every indexer names the same entities differently, so the tables are found by
 * introspection — the same resolution the verification layer uses — rather than
 * being spelled out per indexer in the case config. Resolution is cached after
 * the first success and dropped again whenever a query fails, so a driver that
 * recreates its schema between phases re-resolves instead of going on querying
 * a table that no longer exists.
 *
 * `blockExpr` is a SQL expression yielding the block number of a row; the
 * highest across the event tables is how far the indexer has got. Drivers whose
 * indexer records its own progress pass nothing and read that instead, which is
 * the more accurate reading: it advances through ranges that produced no events.
 */
export function createProgressReader(
  dbUrl: string,
  config: CaseConfig,
  blockExpr?: string
): () => Promise<Progress> {
  const sql = (query: string) => psql(dbUrl, query);
  const specs = config.eventEntities.map((key) => {
    const spec = config.entities.find((entity) => entity.key === key);
    if (!spec) {
      throw new Error(
        `case "${config.name}" lists "${key}" in eventEntities but has no such entity`
      );
    }
    return spec;
  });
  let tables: EntityTable[] | null = null;

  return async () => {
    try {
      tables ??= await resolveEntityTables(sql, specs);
      const counts = tables
        .map((t) => `(SELECT count(*) FROM ${t.qualified}${whereClause(t.predicate)})`)
        .join(" + ");
      // coalesce per table rather than once around the whole expression: an
      // indexer that has written to one event table and not yet to the other
      // would otherwise read as no progress at all.
      const block = blockExpr
        ? `greatest(${tables
            .map(
              (t) =>
                `coalesce((SELECT max(${blockExpr}) FROM ${t.qualified}` +
                `${whereClause(t.predicate)}), 0)`
            )
            .join(", ")})`
        : "0";
      const row = await sql(`SELECT (${counts})::text, (${block})::bigint::text`);
      const [events, highest] = row.split("|");
      return { events: parseInt(events, 10) || 0, block: parseInt(highest, 10) || 0 };
    } catch (err) {
      // The tables may not exist yet, or may have just been dropped and
      // recreated elsewhere. Either way the cached resolution is no longer
      // trustworthy, so the next call resolves again.
      tables = null;
      throw err;
    }
  };
}

/** Blocks past the case's start block, floored at zero. */
export function blocksIndexed(config: CaseConfig, block: number): number {
  return block > config.startBlock ? block - config.startBlock : 0;
}
