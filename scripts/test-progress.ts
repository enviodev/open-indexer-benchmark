// Tests the rule for when a benchmark phase counts as finished.
//
//   node scripts/test-progress.ts

import { PhaseProgress, ROWS_QUIET_MS } from "../cases/lib/progress.ts";

let failures = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = got === want;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` - got ${got}, want ${want}`}`);
  if (!ok) failures++;
}

const RANGE = { blocks: 999, events: 100 };
const WINDOW = { blocks: 999, events: Number.POSITIVE_INFINITY };

/** Read `[time, blocks, events]` in turn, then ask `waited` ms after the last. */
function finished(
  target: typeof RANGE,
  readings: [number, number, number][],
  { waited = 0, exited = false } = {}
) {
  const progress = new PhaseProgress(target, 0);
  for (const [now, blocks, events] of readings) progress.record({ blocks, events }, now);
  return progress.finished(readings.at(-1)![0] + waited, exited);
}

check("short of both is not finished", finished(RANGE, [[1, 500, 50]]), false);
check("stalling short of the end block is not", finished(RANGE, [[1, 500, 50]], { waited: ROWS_QUIET_MS }), false);
check("exiting short of the end block is not", finished(RANGE, [[1, 500, 50]], { exited: true }), false);
check("every event is finished", finished(RANGE, [[1, 500, 100]]), true);
check("the end block with a row missing waits", finished(RANGE, [[1, 999, 99]]), false);
check("a row that never comes ends the wait", finished(RANGE, [[1, 999, 99]], { waited: ROWS_QUIET_MS }), true);
check("so does the process exiting", finished(RANGE, [[1, 999, 99]], { exited: true }), true);
check("rows still arriving restart it", finished(RANGE, [[1, 999, 98], [9_000, 999, 99]], { waited: 5_000 }), false);
check("and so does arriving at the end block", finished(RANGE, [[1, 500, 99], [60_000, 999, 99]], { waited: 500 }), false);
check("a window finishes at its end block", finished(WINDOW, [[1, 999, 1]]), true);
check("and not on any number of events", finished(WINDOW, [[1, 998, 1e9]], { waited: ROWS_QUIET_MS }), false);

{
  const progress = new PhaseProgress(RANGE, 0);
  progress.record({ blocks: 500, events: 50 }, 1_000);
  progress.record({ blocks: 999, events: 99 }, 2_000);
  progress.record({ blocks: 999, events: 99 }, 12_000);
  check("waiting for a missing row is not part of the time taken", progress.movedAt, 2_000);
}

process.exit(failures === 0 ? 0 : 1);
