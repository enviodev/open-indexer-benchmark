import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvmCaseConfig } from "../lib/case.ts";
import {
  canonicalRow,
  encodeAddress,
  encodeAmount,
  encodeSeconds,
} from "../lib/checksum.ts";
import { APPROVAL_TOPIC, TRANSFER_TOPIC } from "../lib/hypersync.ts";

const START_BLOCK = 18_600_000;

// Two thousand blocks of USDC: about the twenty thousand events the other cases
// verify, which the fastest tools index in seconds and the slowest get partway
// through in the five minutes they are given.
const VERIFY_END_BLOCK = 18_601_999;

export const caseConfig: EvmCaseConfig = {
  name: "usdc-account-balances",
  title: "Running Cost",
  dir: dirname(fileURLToPath(import.meta.url)),
  contract: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  startBlock: START_BLOCK,
  verifyEndBlock: VERIFY_END_BLOCK,
  topics: [TRANSFER_TOPIC, APPROVAL_TOPIC],

  // The State Aggregation logic on the busiest ERC-20 there is, so a window
  // never runs out of chain and the balance table keeps growing: millions of
  // holders, where rETH has thousands. Five minutes rather than the usual
  // hundred seconds, because memory is still climbing at a hundred.
  cost: { windowSeconds: 300 },

  entities: [
    {
      key: "transferEvent",
      label: "transfer events",
      tableCandidates: ["TransferEvent", "transfer_event", "transfer"],
      fields: [
        { role: "from", kind: "address", candidates: ["from", "from_address", "sender"] },
        { role: "to", kind: "address", candidates: ["to", "to_address", "receiver"] },
        { role: "amount", kind: "amount", candidates: ["amount", "value"] },
        { role: "timestamp", kind: "seconds", candidates: ["timestamp", "block_timestamp"] },
      ],
    },
    {
      key: "approvalEvent",
      label: "approval events",
      tableCandidates: ["ApprovalEvent", "approval_event", "approval"],
      fields: [
        { role: "owner", kind: "address", candidates: ["owner", "owner_address"] },
        { role: "spender", kind: "address", candidates: ["spender", "spender_address"] },
        { role: "amount", kind: "amount", candidates: ["amount", "value"] },
        { role: "timestamp", kind: "seconds", candidates: ["timestamp", "block_timestamp"] },
      ],
    },
    {
      key: "account",
      label: "account balances",
      tableCandidates: ["Account", "account"],
      keyFieldCount: 1,
      fields: [
        { role: "id", kind: "address", candidates: ["id", "address", "holder"] },
        { role: "balance", kind: "amount", candidates: ["balance"] },
      ],
    },
    {
      key: "allowance",
      label: "allowances",
      tableCandidates: ["Allowance", "allowance"],
      keyFieldCount: 2,
      fields: [
        { role: "owner", kind: "address", candidates: ["owner", "owner_address"] },
        { role: "spender", kind: "address", candidates: ["spender", "spender_address"] },
        { role: "amount", kind: "amount", candidates: ["amount", "value"] },
      ],
    },
  ],

  computeExpected(logs) {
    // Mirrors the case logic in the README: balances accumulate transfer
    // deltas (so a self-transfer nets to zero) and an allowance is overwritten
    // by the latest Approval for its (owner, spender) pair.
    const balances = new Map<string, bigint>();
    const allowances = new Map<string, string[]>();
    const transferRows: string[] = [];
    const approvalRows: string[] = [];

    for (const log of logs) {
      if (log.topic0 === TRANSFER_TOPIC) {
        const from = encodeAddress(log.arg0);
        const to = encodeAddress(log.arg1);
        balances.set(from, (balances.get(from) ?? BigInt(0)) - log.value);
        balances.set(to, (balances.get(to) ?? BigInt(0)) + log.value);
        transferRows.push(
          canonicalRow([
            from,
            to,
            encodeAmount(log.value),
            encodeSeconds(log.timestamp),
          ])
        );
      } else if (log.topic0 === APPROVAL_TOPIC) {
        const owner = encodeAddress(log.arg0);
        const spender = encodeAddress(log.arg1);
        allowances.set(`${owner}|${spender}`, [
          owner,
          spender,
          encodeAmount(log.value),
        ]);
        approvalRows.push(
          canonicalRow([
            owner,
            spender,
            encodeAmount(log.value),
            encodeSeconds(log.timestamp),
          ])
        );
      }
    }

    const accountRows = [...balances].map(([address, balance]) =>
      canonicalRow([address, encodeAmount(balance)])
    );
    const allowanceRows = [...allowances.values()].map((fields) =>
      canonicalRow(fields)
    );

    return {
      totalEvents: transferRows.length + approvalRows.length,
      entities: {
        transferEvent: transferRows,
        approvalEvent: approvalRows,
        account: accountRows,
        allowance: allowanceRows,
      },
    };
  },

  eventEntities: ["transferEvent", "approvalEvent"],
};
