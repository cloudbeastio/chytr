/**
 * Classify routine_mint_occurrence RPC results. Import-free so Node tests
 * can load it without Deno.
 */

export type MintOutcome = {
  ok: boolean;
  minted?: number;
  reason?: string;
  error?: string;
  task_ids?: string[];
};

export function classifyMintOutcome(raw: unknown): {
  minted: number;
  skip: boolean;
  error: string | null;
  reason: string | null;
} {
  if (!raw || typeof raw !== "object") {
    return { minted: 0, skip: false, error: "mint_rpc_failed", reason: null };
  }
  const row = raw as MintOutcome;
  if (row.ok !== true) {
    const reason = typeof row.reason === "string" ? row.reason : null;
    const error = typeof row.error === "string" ? row.error : reason ?? "mint_failed";
    const skipReasons = new Set([
      "tick_off",
      "routine_disabled",
      "routine_missing",
      "project_required",
      "unbound",
      "already_minted",
      "already_minted_or_empty",
    ]);
    return {
      minted: 0,
      skip: Boolean(reason && skipReasons.has(reason)),
      error,
      reason,
    };
  }
  const minted = typeof row.minted === "number" && Number.isFinite(row.minted)
    ? row.minted
    : 0;
  return {
    minted,
    skip: minted === 0,
    error: null,
    reason: typeof row.reason === "string" ? row.reason : "minted",
  };
}
