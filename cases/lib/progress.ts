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

/**
 * What to multiply a partial run's storage by to estimate the full range's, or
 * null when it covered too little of the range to say.
 */
export function storageScale(indexedShare: number): number | null {
  return indexedShare < MIN_STORAGE_SHARE ? null : 1 / indexedShare;
}
