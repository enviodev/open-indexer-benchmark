import {
  fetchFactoryLogs,
  fetchLogs,
  type DecodedLog,
  type FetchProgress,
} from "./hypersync.ts";
import type { EntitySpec } from "./checksum.ts";
import type { EthCallInterceptor } from "./rpc-mock.ts";

export interface ExpectedData {
  totalEvents: number;
  /** Canonical rows per entity key, in the encoding the checksum hashes. */
  entities: Record<string, string[]>;
}

/** Ground-truth rows for a case, plus how far into the range they reach. */
export interface GroundTruth extends ExpectedData {
  /**
   * The highest block in the range that carries an event, which is not
   * necessarily the last block of the range — the last blocks are often empty.
   */
  lastEventBlock: number;
}

/** What every case declares, whichever chain it reads. */
interface CommonCaseConfig {
  /** Directory name under cases/, e.g. "erc20-transfer-events". */
  name: string;
  /** Human-readable case name used in headings. */
  title: string;
  /** Absolute path to the case directory. */
  dir: string;
  startBlock: number;
  /**
   * Inclusive end block of the bounded verification run. Size it by what the
   * case has to demonstrate rather than by what the slowest indexer can reach:
   * a run that hits the phase timeout is still verified and published, over the
   * share of the range it covered.
   */
  verifyEndBlock: number;
  /**
   * Inclusive end block of the throughput window, when the default — as far
   * towards the chain head as anything could get — would measure the wrong
   * thing. Pin it where a case's events are concentrated, so the window
   * measures work rather than the cost of scanning past empty blocks. The
   * fastest indexer may then reach it before the window closes, and its rate is
   * computed over the time it took — but leave it at least 30 seconds of work,
   * or startup and polling distort the rate (the runner warns below that).
   */
  throughputEndBlock?: number;
  /**
   * Set for a case whose handlers read contract state. Every tool is then
   * pointed at an endpoint that answers those calls itself — same latency and
   * the same answers for everyone, and no limit on how many it will answer at
   * once — instead of at a real node, whose response times no two runs would
   * share. See ./rpc-mock.ts.
   */
  ethCall?: EthCallInterceptor;
  /**
   * Tools that cannot express this case at all, keyed by driver name, with the
   * reason. They are skipped rather than run, and published as a row of dashes
   * carrying the reason as a numbered note — a tool that cannot do something
   * should be visible in the table, not quietly absent from it.
   */
  unsupported?: Record<string, string>;
  /**
   * Tools that do not offer this source for this chain at all — not a missing
   * feature, but a combination that does not exist (SQD has no Solana RPC
   * source, for one). Skipped like an unsupported tool, and listed with the
   * reason in a run's report, but left out of the README: there is nothing
   * the row could ever measure.
   */
  unavailable?: Record<string, string>;
  /**
   * Tools this scenario runs only when it is run by hand. A row that needs an
   * endpoint the project pays for by the request has no business in a run that
   * fires on every push, so CI leaves these out and `scripts/run-local.ts`
   * puts them back.
   */
  localOnly?: string[];
  /**
   * Tools CI runs apart from each other, group after group, with the tools no
   * group names last. Set it where the load of the fast tools on the shared
   * endpoint slows the others down; by default a scenario's tools all run side
   * by side.
   */
  runGroups?: string[][];
  /** Entities checked against the ground truth. */
  entities: EntitySpec[];
  /**
   * Keys of the entities that hold one row per processed event, so their row
   * counts sum to the number of events an indexer has got through. Aggregated
   * entities (a balance, an allowance) are deliberately excluded: they collapse
   * many events into one row and would understate progress.
   *
   * The tables backing them are found by introspection from the same
   * `tableCandidates`, so this stays one list rather than one per indexer.
   */
  eventEntities: string[];
  /**
   * Set when the case makes an indexer act on every block, not just on events.
   * Every block a tool gets through then counts as a row in its rows/s, next to
   * the events it stored. Blocks are counted from its position in the chain,
   * because their writes overwrite each other and leave no rows to count.
   */
  countsBlockHandlers?: boolean;
}

/** A case reading an EVM chain, whose ground truth is built from logs. */
export interface EvmCaseConfig extends CommonCaseConfig {
  /**
   * The contract the case indexes. A factory case may list several — different
   * deployments of the same protocol, which the ground truth reads together.
   */
  contract: string | string[];
  /** Event topic0 values the case indexes on `contract`. */
  topics: string[];
  /**
   * Set for a factory case: `contract` is then the factory, and these are the
   * topics indexed on the child contracts it announces. `childOf` names the
   * child a factory log created, so the ground truth can be built in two
   * passes without the case having to know how HyperSync is queried.
   */
  child?: {
    topics: string[];
    childOf: (log: DecodedLog) => string;
  };
  /** Replays the case logic over raw logs to produce the expected rows. */
  computeExpected(logs: DecodedLog[]): ExpectedData;
}

/**
 * A case the log path cannot express, which builds its own ground truth —
 * from a second reading of the chain, or from a snapshot of its reference
 * implementation where the logic is not replayable from raw data. Solana is
 * one; an EVM case that reads blocks as well as logs is another.
 */
export interface CustomCaseConfig extends CommonCaseConfig {
  /** The chain it reads, which a case built from logs is always on: EVM. */
  chain: "evm" | "solana";
  buildGroundTruth(
    token: string,
    onProgress?: (progress: FetchProgress) => void
  ): Promise<GroundTruth>;
}

export type CaseConfig = EvmCaseConfig | CustomCaseConfig;

export function isEvmCase(config: CaseConfig): config is EvmCaseConfig {
  return "topics" in config;
}

/**
 * The ground truth for a case, however it is built. Callers verify against it
 * and generate it from the same function, so the two can never disagree about
 * what a case expects.
 */
export async function buildGroundTruth(
  config: CaseConfig,
  token: string,
  onProgress?: (progress: FetchProgress) => void
): Promise<GroundTruth> {
  if (!isEvmCase(config)) return config.buildGroundTruth(token, onProgress);

  const logs = await fetchCaseLogs(config, token, onProgress);
  if (logs.length === 0) {
    throw new Error(
      `No logs found for ${config.name} — check the contract address and block range`
    );
  }
  const { totalEvents, entities } = config.computeExpected(logs);
  if (totalEvents !== logs.length) {
    throw new Error(
      `${config.name}: case logic accounted for ${totalEvents} of ${logs.length} ` +
        `logs — a topic is being fetched but not handled`
    );
  }
  const lastEventBlock = logs.reduce(
    (highest, log) => (log.blockNumber > highest ? log.blockNumber : highest),
    config.startBlock
  );
  return { totalEvents, entities, lastEventBlock };
}

/**
 * Every log a case's ground truth is built from, in the order an indexer would
 * see them. A factory case reads in two passes — the factory, then the children
 * it announced — and a plain case reads one contract; callers should not have
 * to care which, so both the runner and the ground-truth generator come
 * through here.
 */
export function fetchCaseLogs(
  config: EvmCaseConfig,
  token: string,
  onProgress?: (progress: FetchProgress) => void
): Promise<DecodedLog[]> {
  const range = {
    token,
    fromBlock: config.startBlock,
    toBlock: config.verifyEndBlock,
    onProgress,
  };
  return config.child
    ? fetchFactoryLogs({
        ...range,
        factory: config.contract,
        factoryTopics: config.topics,
        childTopics: config.child.topics,
        childOf: config.child.childOf,
      })
    : fetchLogs({ ...range, address: config.contract, topics: config.topics });
}
