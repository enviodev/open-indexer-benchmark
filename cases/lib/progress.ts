// When a phase counts as finished, and how a partial run's storage is scaled.
// Kept apart from the runner so both rules can be tested without an indexer.

import type { Snapshot } from "./drivers/common.ts";

/**
 * How long the row count has to stand still, with the block position already at
 * the end of the range, before the rows that are there are taken as all of them.
 */
export const ROWS_QUIET_MS = 10_000;

/**
 * The smallest share of the verification range a partial run's storage is
 * extrapolated from. What a nearly empty table occupies is mostly fixed cost,
 * and multiplying that by a hundred reports a size no run would reach.
 */
export const MIN_STORAGE_SHARE = 0.25;

/**
 * Whether a reading means the phase is done. Where the block position can run
 * ahead of the committed rows, the range is only finished once the rows are
 * there too, or have stopped arriving: a tool that lost one has finished as
 * surely as one that did not, and it is verification that has to say so.
 *
 * The throughput window has no event target (`Infinity`), so there is no row
 * count to hold it to.
 */
export function hasReachedTarget(
  s: Snapshot,
  target: { blocks: number; events: number },
  rowsQuietMs: number
): boolean {
  if (s.events >= target.events) return true;
  if (s.blocks < target.blocks) return false;
  return (
    target.events === Number.POSITIVE_INFINITY ||
    !s.positionLeadsRows ||
    rowsQuietMs >= ROWS_QUIET_MS
  );
}

/** The readings of one phase, and whether the latest of them ends it. */
export class PhaseProgress {
  last: Snapshot = { blocks: 0, events: 0 };
  private quietSince: number;
  private readonly target: { blocks: number; events: number };

  constructor(target: { blocks: number; events: number }, now: number) {
    this.target = target;
    this.quietSince = now;
  }

  record(next: Snapshot, now: number) {
    // Arriving at the end block restarts the wait too: rows that stood still
    // on the way there say nothing about the ones still being committed.
    const arrived = this.last.blocks < this.target.blocks && next.blocks >= this.target.blocks;
    if (arrived || next.events !== this.last.events) this.quietSince = now;
    this.last = next;
  }

  /** A process that has exited will commit nothing more, so its rows are quiet. */
  finished(now: number, exited: boolean): boolean {
    const quietMs = exited ? Number.POSITIVE_INFINITY : now - this.quietSince;
    return hasReachedTarget(this.last, this.target, quietMs);
  }
}

/**
 * What to multiply a partial run's storage by to estimate the full range's, or
 * null when it covered too little of the range to say.
 */
export function storageScale(indexedShare: number): number | null {
  return indexedShare < MIN_STORAGE_SHARE ? null : 1 / indexedShare;
}
