// Splits each scenario into the groups of tools CI runs one after another.
//
//   SLOTS='[{"case":"safe-factory-registrations","indexers":["envio","ponder"]}]' \
//     node scripts/scenario-slots.ts [count]
//
// A scenario is one group unless its case config sets `runGroups`. With a
// count the list is padded to that many slots, one per `scenario-N` job in
// benchmark-round.yml, and more groups than that is an error rather than a
// scenario silently missing from the run.

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Slot {
  case: string;
  indexers: string[];
}

/** The groups in run order, tools no group names last. Empty groups are left out. */
export function splitGroups(indexers: string[], runGroups: string[][] = []): string[][] {
  const named = new Set(runGroups.flat());
  return [
    ...runGroups.map((group) => indexers.filter((indexer) => group.includes(indexer))),
    indexers.filter((indexer) => !named.has(indexer)),
  ].filter((group) => group.length > 0);
}

export async function scenarioSlots(slots: Slot[], count?: number): Promise<Slot[]> {
  const split: Slot[] = [];
  for (const { case: benchCase, indexers } of slots) {
    const { caseConfig } = await import(resolve(ROOT, "cases", benchCase, "case.config.ts"));
    for (const group of splitGroups(indexers, caseConfig.runGroups)) {
      split.push({ case: benchCase, indexers: group });
    }
  }
  if (count === undefined) return split;
  if (split.length > count) {
    throw new Error(
      `${split.length} scenario groups for ${count} slots; add a scenario-N job to benchmark-round.yml`
    );
  }
  const empty = Array.from({ length: count - split.length }, () => ({ case: "", indexers: [] }));
  return [...split, ...empty];
}

if (import.meta.filename === process.argv[1]) {
  const count = process.argv[2] === undefined ? undefined : Number(process.argv[2]);
  console.log(JSON.stringify(await scenarioSlots(JSON.parse(process.env.SLOTS ?? "[]"), count)));
}
