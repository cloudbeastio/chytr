// Canonical provenance vocabulary + the apply_field_write() chokepoint client.
//
// The DB is the precedence authority since (earlier migration):
// public.provenance_precedence seeds the canonical src vocabulary
// (human > crm > agent > enrichment > import; lower rank wins, equal rank =
// newer wins) and public.apply_field_write() does the compare, the column
// write, the field_provenance stamp (both `src` canonical + `source`
// legacy-compat spellings), and the field_history append atomically.
//
// TS writers must NOT re-implement the rank compare or hand-write
// field_provenance entries — that is exactly the vocab drift the chokepoint
// exists to end (DB-SoT cutover handoff §B5). Route every entity field write
// through applyFieldWrite() below with a canonical src.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

/** Canonical provenance sources — must match public.provenance_precedence. */
export type CanonicalProvSrc = "human" | "crm" | "agent" | "enrichment" | "import";

export const PROV_SRC_HUMAN: CanonicalProvSrc = "human";
export const PROV_SRC_CRM: CanonicalProvSrc = "crm";
export const PROV_SRC_AGENT: CanonicalProvSrc = "agent";
export const PROV_SRC_ENRICHMENT: CanonicalProvSrc = "enrichment";
export const PROV_SRC_IMPORT: CanonicalProvSrc = "import";

export type ApplyFieldWriteResult = {
  applied: boolean;
  /** first_write | higher_precedence | equal_precedence_newer_wins | lower_precedence | rpc_error */
  reason?: string;
  /** set only when reason === "rpc_error" (transport / RAISE from the function) */
  error?: string;
  [key: string]: unknown;
};

/**
 * One precedence-checked field write through public.apply_field_write().
 *
 * Never throws: a per-field failure returns {applied:false, reason:"rpc_error",
 * error} so batch workers keep draining. applied=false with reason
 * "lower_precedence" is the normal no-op skip (an existing higher-precedence —
 * e.g. human — stamp outranks this write).
 */
export async function applyFieldWrite(
  sb: SupabaseClient,
  args: {
    table: "accounts" | "contacts" | "deals" | "projects" | "campaigns" | "territories";
    id: string;
    field: string;
    value: unknown;
    src: CanonicalProvSrc;
    /** who is writing — worker name (optionally suffixed with a trace id) or user uuid */
    actor: string;
    confidence?: number | null;
  },
): Promise<ApplyFieldWriteResult> {
  const { data, error } = await sb.rpc("apply_field_write", {
    p_table: args.table,
    p_id: args.id,
    p_field: args.field,
    p_value: args.value,
    p_src: args.src,
    p_actor: args.actor,
    p_confidence: args.confidence ?? null,
  });
  if (error) {
    return { applied: false, reason: "rpc_error", error: error.message };
  }
  return (data ?? { applied: false, reason: "rpc_error", error: "empty rpc response" }) as ApplyFieldWriteResult;
}
