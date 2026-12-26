import type { SupabaseClient } from "@supabase/supabase-js";

type WithAccountIds = {
  account_id?: string | null;
  client_account_id?: string | null;
};

/**
 * Attach account_name / client_account_name for cockpit list cards.
 * cockpit_data RPC only returns account_id today — names come from a cheap follow-up.
 */
export async function enrichAccountNames<T extends WithAccountIds>(
  sb: SupabaseClient,
  rows: T[],
): Promise<
  Array<T & { account_name?: string | null; client_account_name?: string | null }>
> {
  if (!rows.length) return rows;

  const ids = new Set<string>();
  for (const r of rows) {
    if (typeof r.account_id === "string" && r.account_id) ids.add(r.account_id);
    if (typeof r.client_account_id === "string" && r.client_account_id) {
      ids.add(r.client_account_id);
    }
  }
  if (ids.size === 0) {
    return rows.map((r) => ({
      ...r,
      account_name: null,
      client_account_name: null,
    }));
  }

  const { data, error } = await sb
    .from("accounts")
    .select("id,name")
    .in("id", [...ids]);
  if (error) {
    // Non-fatal — UI falls back to generic chip label.
    console.error("enrichAccountNames:", error.message);
    return rows.map((r) => ({
      ...r,
      account_name: null,
      client_account_name: null,
    }));
  }

  const byId = new Map<string, string>();
  for (const a of data ?? []) {
    if (a?.id && a.name) byId.set(String(a.id), String(a.name));
  }

  return rows.map((r) => ({
    ...r,
    account_name:
      typeof r.account_id === "string" ? byId.get(r.account_id) ?? null : null,
    client_account_name:
      typeof r.client_account_id === "string"
        ? byId.get(r.client_account_id) ?? null
        : null,
  }));
}
