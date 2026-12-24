// Tests when a benchmark phase counts as finished, and when a partial run's
// storage is scaled up.
//
//   node scripts/test-progress.ts

import type { Snapshot } from "../cases/lib/drivers/common.ts";
import { hasReachedTarget, PhaseProgress, ROWS_QUIET_MS, storageScale } from "../cases/lib/progress.ts";

let failures = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = got === want;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` - got ${got}, want ${want}`}`);
  if (!ok) failures++;
}

const range = { blocks: 999, events: 100 };
const window = { blocks: 999, events: Number.POSITIVE_INFINITY };
const at = (blocks: number, events: number, positionLeadsRows = false): Snapshot => ({
  blocks,
  events,
  positionLeadsRows,
});

check("short of both is not finished", hasReachedTarget(at(500, 50), range, 0), false);
check("a quiet row count short of the range is not finished", hasReachedTarget(at(500, 50, true), range, ROWS_QUIET_MS), false);
check("every event is finished", hasReachedTarget(at(500, 100), range, 0), true);
check("the last block is finished", hasReachedTarget(at(999, 99), range, 0), true);
check("a position ahead of its rows waits for them", hasReachedTarget(at(999, 99, true), range, 0), false);
check("a row that never comes ends the wait, for verification to report", hasReachedTarget(at(999, 99, true), range, ROWS_QUIET_MS), true);
check("a window finishes on its position alone", hasReachedTarget(at(999, 1, true), window, 0), true);
check("a window short of its end block does not", hasReachedTarget(at(998, 1e9), window, ROWS_QUIET_MS), false);

/** A phase that read `readings` in turn, at the given times. */
const phase = (...readings: [number, Snapshot][]) => {
  const progress = new PhaseProgress(range, 0);
  for (const [now, snapshot] of readings) progress.record(snapshot, now);
  return progress;
};
const short = phase([1_000, at(999, 99, true)]);
check("one row short and still running waits", short.finished(1_600, false), false);
check("one row short after exiting is finished", short.finished(1_600, true), true);
check("exiting short of the end block is not", phase([1_000, at(500, 50, true)]).finished(1_600, true), false);
check(
  "a slow batch before the end block does not count as quiet",
  phase([1_000, at(500, 99, true)], [60_000, at(999, 99, true)]).finished(60_500, false),
  false
);

check("nothing indexed gives no storage estimate", storageScale(0), null);
check("just under a quarter gives none either", storageScale(0.24), null);
check("a quarter is scaled to the whole", storageScale(0.25), 4);

process.exit(failures === 0 ? 0 : 1);
