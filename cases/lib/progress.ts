// When a benchmark phase counts as finished. Kept apart from the runner so the
// rule can be tested without an indexer.

import type { Snapshot } from "./drivers/common.ts";

/**
 * How long the row count has to stand still, with the block position already at
 * the end of the range, before the rows that are there are taken as all of them.
 */
export const ROWS_QUIET_MS = 10_000;

/** The readings of one phase, and whether the latest of them ends it. */
export class PhaseProgress {
  last: Snapshot = { blocks: 0, events: 0 };
  /** When the phase last got further: its rows grew, or it reached the end block. */
  movedAt: number;
  private readonly target: Snapshot;

  /** A throughput window has no event target, which is `Infinity` here. */
  constructor(target: Snapshot, now: number) {
    this.target = target;
    this.movedAt = now;
  }

  /** Take a reading, made at `now`. */
  record(next: Snapshot, now: number) {
    // Arriving at the end block counts: rows that stood still on the way there
    // say nothing about the ones still being committed.
    const arrived = this.last.blocks < this.target.blocks && next.blocks >= this.target.blocks;
    if (arrived || next.events !== this.last.events) this.movedAt = now;
    this.last = next;
  }

  /**
   * A block position can reach the end of the range before the last batch of
   * rows is committed, so a range is finished once its rows are there too, or
   * have stopped arriving. A tool that lost one has finished as surely as one
   * that did not, and it is verification that has to say so. A process that has
   * exited will commit nothing more, so there is nothing to wait for.
   */
  finished(now: number, exited: boolean): boolean {
    if (this.last.events >= this.target.events) return true;
    if (this.last.blocks < this.target.blocks) return false;
    return (
      this.target.events === Number.POSITIVE_INFINITY ||
      exited ||
      now - this.movedAt >= ROWS_QUIET_MS
    );
  }
}
