/**
 * Account/contact merge mint helpers — Cockpit drawer path.
 *
 * Mirrors projects (`lib/projectCleanup.ts` merge section): the drawer NEVER
 * executes a merge. It mints a pending `graph_entity_merge` card; the operator's
 * approve-click runs `execute_entity_merge` via on_approve.
 *
 * Accounts/contacts use the canonical producer `mint_entity_merge_card`
 * (contacts|accounts only). Projects insert the approvals row directly
 * because that producer does not allow-list projects.
 */

export const ENTITY_MERGE_TABLES = ["accounts", "contacts"] as const;
export type EntityMergeTable = (typeof ENTITY_MERGE_TABLES)[number];

export function isEntityMergeTable(v: unknown): v is EntityMergeTable {
  return (
    typeof v === "string" &&
    (ENTITY_MERGE_TABLES as readonly string[]).includes(v)
  );
}

export type EntityMergeMintReceipt = {
  ok: true;
  minted: boolean;
  already_pending?: boolean;
  approval_id: string;
  item_type: "graph_entity_merge";
  status: string;
  title?: string;
  record_table: EntityMergeTable;
  winner: { id: string; name: string | null };
  loser: { id: string; name: string | null };
  child_counts: Record<string, unknown>;
  winner_matches_rule?: boolean;
};

/** Accounts: loser hard-deleted. Contacts: tombstoned. */
export function mergeIrreversibilityWarning(table: EntityMergeTable): string {
  if (table === "accounts") {
    return (
      "IRREVERSIBLE. An accounts merge reparents every child row onto the winner " +
      "and then DELETES the loser account. The loser's name becomes an alias on " +
      "the winner, but the merge itself cannot be undone."
    );
  }
  return (
    "A contacts merge tombstones the loser (canonical_contact_id → winner) and " +
    "reparents its children. Reversal is a manual repair, not a click."
  );
}

export function mergeApprovalEffect(table: EntityMergeTable): string {
  if (table === "accounts") {
    return (
      "Approving this card EXECUTES the merge: children reparent onto the winner " +
      "and the losing account row is deleted. No undo after the approve-click."
    );
  }
  return (
    "Approving this card EXECUTES the merge: children reparent onto the winner " +
    "and the losing contact is tombstoned. No confirmation step after the approve-click."
  );
}

export function singularMergeNoun(table: EntityMergeTable): string {
  return table === "accounts" ? "account" : "contact";
}

export function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}
