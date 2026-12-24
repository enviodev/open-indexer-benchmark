import { execFile, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { exec, kill, psql, start, waitPg, signalGroup } from "../process.ts";
import {
  blocksIndexed,
  createProgressReader,
  port,
  type DriverFactory,
} from "./common.ts";

const PG_PORT = port(5440);

/**
 * The health and metrics server rindexer starts beside the indexer. Only the
 * reliability project reads this (its rindexer.yaml sets `health_port` from
 * it), so that copies of it running side by side do not collide.
 */
const HEALTH_PORT = port(8082);
export const RINDEXER_DB_URL = `postgresql://postgres:rindexer@localhost:${PG_PORT}/postgres`;

/**
 * The CLI release the no-code projects run on. Pinned like every other tool's
 * version, so a rate can only move when a commit moves it; the rust projects
 * pin the crate to the same release in their Cargo.toml. 0.43.0 is the oldest that will do: an
 * earlier CLI ignores `networks[].hypersync` and quietly serves the run over
 * RPC.
 */
export const RINDEXER_VERSION = "1.2.2";

/** The version of the CLI at `bin`, or null when there is none to ask. */
async function cliVersion(bin: string): Promise<string | null> {
  if (!existsSync(bin)) return null;
  try {
    const { stdout } = await promisify(execFile)(bin, ["--version"]);
    return stdout.trim().split(/\s+/).pop()?.replace(/^v/, "") ?? null;
  } catch {
    return null; // A broken install is one to replace.
  }
}

export const rindexerDriver = (mode: "rpc" | "hypersync"): DriverFactory => ({
  config,
  rpcUrl,
  endBlock,
}) => {
  const dir = resolve(config.dir, "rindexer");
  const env = {
    ...process.env,
    ETHEREUM_RPC: rpcUrl,
    DATABASE_URL: RINDEXER_DB_URL,
    POSTGRES_PASSWORD: "rindexer",
    // Published by the compose file, which defaults to the same port.
    RINDEXER_PG_PORT: String(PG_PORT),
    RINDEXER_HEALTH_PORT: String(HEALTH_PORT),
    RINDEXER_END_BLOCK: String(endBlock),
    // One project directory serves both rows: rindexer.yaml substitutes these,
    // so the yaml stays the single place the configuration is written down.
    // The per-request range cap and the historic fetch fan-out exist to work
    // around eth_getLogs limits, so the hypersync row leaves both at
    // rindexer's defaults. rindexer picks the HyperSync API token up from
    // ENVIO_API_TOKEN on its own, which the benchmark already requires.
    RINDEXER_HYPERSYNC: mode === "hypersync" ? "true" : "false",
    RINDEXER_MAX_BLOCK_RANGE: mode === "hypersync" ? "50000" : "1000",
    RINDEXER_FETCH_CONCURRENCY: mode === "hypersync" ? "1" : "10",
  };
  const cliDir = resolve(process.env.HOME ?? "~", ".config", ".rindexer");
  const bin = resolve(cliDir, "bin", "rindexer");
  // A no-code project is driven entirely by rindexer.yaml and run through the
  // CLI. A rust project is a crate of its own: the aggregation lives in handler
  // code, so it is compiled ahead of the timer and the resulting binary is what
  // gets launched.
  const isRustProject = existsSync(resolve(dir, "Cargo.toml"));
  // The binary carries the crate's name.
  const crateName = isRustProject
    ? /name\s*=\s*"([^"]+)"/.exec(readFileSync(resolve(dir, "Cargo.toml"), "utf8"))?.[1]
    : undefined;
  const rustBin = resolve(dir, "target", "release", crateName ?? "erc20indexer");
  let proc: ChildProcess | null = null;
  let done = false;

  // rindexer keeps its sync position in an internal schema whose layout is not
  // part of its public interface, but every event row carries the block it came
  // from, so events are counted from the event tables themselves.
  const readProgress = createProgressReader(RINDEXER_DB_URL, config, "block_number");

  // The block figure needs more care: rindexer indexes every registered event
  // as its own parallel stream, so the highest block among the event tables is
  // only the *fastest* stream's position. Reporting it lets a range run look
  // finished — and get stopped — while slower streams still have batches in
  // flight, which truncates their tail. rindexer does persist each stream's
  // own watermark (rindexer_internal.*.last_synced_block), and the minimum of
  // those is the block every stream has truly reached.
  async function minSyncedBlock(): Promise<number | null> {
    try {
      const tables = await psql(
        RINDEXER_DB_URL,
        "SELECT table_name FROM information_schema.columns " +
          "WHERE table_schema='rindexer_internal' AND column_name='last_synced_block'"
      );
      const names = tables.split("\n").filter(Boolean);
      if (names.length === 0) return null;
      const union = names
        .map((t) => `SELECT MIN(last_synced_block) AS b FROM rindexer_internal."${t}"`)
        .join(" UNION ALL ");
      const min = await psql(
        RINDEXER_DB_URL,
        `SELECT (COALESCE(MIN(b), 0))::bigint::text FROM (${union}) u`
      );
      const value = parseInt(min, 10);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  return {
    dbUrl: RINDEXER_DB_URL,
    async prepare() {
      // A rust project runs its own binary, so the CLI is only needed to drive
      // a no-code one.
      if (!isRustProject && (await cliVersion(bin)) !== RINDEXER_VERSION) {
        console.log(`Installing rindexer ${RINDEXER_VERSION}...\n`);
        // Retried so a transient download failure doesn't fail the benchmark.
        await exec(
          "bash",
          [
            "-c",
            "set -o pipefail; for i in 1 2 3; do curl -fsSL https://rindexer.xyz/install.sh | " +
              `bash -s -- --version ${RINDEXER_VERSION} && exit 0; ` +
              'echo "rindexer install attempt $i failed; retrying..." >&2; sleep $((i * 5)); done; exit 1',
          ],
          dir,
          // Without it the installer picks a directory from XDG_CONFIG_HOME.
          { ...env, RINDEXER_DIR: cliDir }
        );
        const installed = await cliVersion(bin);
        if (installed !== RINDEXER_VERSION) {
          throw new Error(`expected rindexer ${RINDEXER_VERSION} at ${bin}, found ${installed}`);
        }
      }

      // CI builds the binary once, in a job of its own, and says so.
      if (isRustProject && !(process.env.RINDEXER_PREBUILT === "1" && existsSync(rustBin))) {
        console.log("Building the rindexer rust project...\n");
        await exec("cargo", ["build", "--release", "--locked"], dir, env);
      }

      console.log("Starting PostgreSQL via docker compose...");
      await exec("docker", ["compose", "down", "-v"], dir, env).catch(() => {});
      await exec("docker", ["compose", "up", "-d"], dir, env);
      await waitPg(RINDEXER_DB_URL, "SELECT 1");
    },
    async launch() {
      // Indexer only. The benchmark reads PostgreSQL directly, so serving a
      // GraphQL API alongside the indexing would be work no measurement uses —
      // and work the other indexers are not doing.
      proc = isRustProject
        ? start(rustBin, ["--indexer"], dir, env)
        : start(bin, ["start", "indexer"], dir, env);
      // A relaunch starts alive, and only this process's exit counts: one
      // killed just before it can report its exit after this one started.
      done = false;
      const current = proc;
      current.on("exit", () => {
        if (proc === current || proc === null) done = true;
      });
    },
    async snapshot() {
      const { events, block } = await readProgress();
      const synced = await minSyncedBlock();
      return { events, blocks: blocksIndexed(config, synced ?? block) };
    },
    async stop() {
      await kill(proc);
      proc = null;
    },
    async cleanup() {
      await exec("docker", ["compose", "down", "-v"], dir, env).catch(() => {});
    },
    signal: (signal) => signalGroup(proc, signal),
    exited: () => done,
  };
};
