import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

/** Logs + JSON-RPC / tool_error text; prefers PostgREST / Supabase `{ message, code, details, hint }`. */
function formatRpcOrUnknownError(e: unknown): string {
  if (e instanceof Error) {
    const any = e as Error & { code?: string | number; details?: string; hint?: string };
    const bits = [any.message];
    if (any.code != null && String(any.code).length) bits.push(`[${any.code}]`);
    if (typeof any.details === "string" && any.details.length) bits.push(any.details);
    if (typeof any.hint === "string" && any.hint.length) bits.push(`hint: ${any.hint}`);
    if (bits.length > 1) return bits.filter(Boolean).join(" ");
    return any.message;
  }
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const msg = typeof o.message === "string" ? o.message : "";
    const code = o.code != null ? String(o.code) : "";
    const details = typeof o.details === "string" ? o.details : "";
    const hint = typeof o.hint === "string" ? o.hint : "";
    if (msg || code || details || hint) {
      const parts = [msg, code ? `[${code}]` : "", details, hint ? `hint: ${hint}` : ""].filter(Boolean);
      return parts.join(" ");
    }
  }
  try {
    const s = JSON.stringify(e);
    return s.length > 2_000 ? `${s.slice(0, 2_000)}…` : s;
  } catch {
    return String(e);
  }
}

/**
 * T####### — attach first-class Globex columns + deal_contact_roles for deals.
 *
 * `entity_get_full` has no deals branch at all, so `account`/`contact` are
 * structurally always null for a deal even though `deals.account_id` is correctly
 * populated. This fills in `merged.account` and `merged.deal_contacts` — the same
 * defensive post-fetch pattern `entity_get`'s handler already applies (T####### /
 * 2026-09-10 postmortem review, correction 3).
 *
 * Shared between `mcp/index.ts`'s `entity_get` handler and
 * `mcp/entityContextQueryTools.ts`'s `entity_context_query` card assembly
 * (2026-09-25 fix — `entity_context_query` had its own partial, deal-row-only
 * re-fetch that never called this helper, so its card's `account`/`deal_contacts`
 * stayed null/empty despite the header comment claiming parity with `entity_get`;
 * see `(internal design doc)`).
 */
export async function enrichDealEntityGet(
  serviceSb: SupabaseClient,
  merged: Record<string, unknown>,
): Promise<void> {
  const ent = merged.entity;
  if (!ent || typeof ent !== "object" || Array.isArray(ent)) return;
  const e = ent as Record<string, unknown>;
  const recordTable = String(e.record_table ?? "");
  const recordId = String(e.record_id ?? "");
  if (recordTable !== "deals" || !recordId) return;

  const { data: deal, error: dealErr } = await serviceSb
    .from("deals")
    .select(
      "id, name, stage, status, closed, forecast_category, forecast_percentage, amount_cents, value, account_id, campaign_id, close_date, scorecard, deal_summary, deal_details, product_offering, strategic_questions, next_steps, updated_at",
    )
    .eq("id", recordId)
    .maybeSingle();
  if (dealErr) {
    console.error("[mcp] enrichDealEntityGet deal", formatRpcOrUnknownError(dealErr));
    merged.deal_enrich_error = formatRpcOrUnknownError(dealErr);
    return;
  }
  if (deal) {
    merged.deal = deal;
    // Parity with scorecard_get(deals): surface ARMBAR payload under scorecard.
    if (deal.scorecard != null && merged.scorecard == null) {
      merged.scorecard = {
        record_table: "deals",
        record_id: deal.id,
        payload: deal.scorecard,
        source: "deals.scorecard",
      };
    }
    if (merged.account == null && deal.account_id) {
      const { data: account, error: accountErr } = await serviceSb
        .from("accounts")
        .select("*")
        .eq("id", deal.account_id)
        .maybeSingle();
      if (accountErr) {
        console.error("[mcp] enrichDealEntityGet account", formatRpcOrUnknownError(accountErr));
      } else if (account) {
        merged.account = account;
      }
    }
  }

  const { data: roles, error: rolesErr } = await serviceSb
    .from("deal_contact_roles")
    .select(
      "role, is_primary, notes, contact:contacts(id, full_name, title, email, phone_primary)",
    )
    .eq("deal_id", recordId);
  if (rolesErr) {
    console.error("[mcp] enrichDealEntityGet roles", formatRpcOrUnknownError(rolesErr));
    merged.deal_contacts_error = formatRpcOrUnknownError(rolesErr);
  } else {
    merged.deal_contacts = roles ?? [];
  }
}
