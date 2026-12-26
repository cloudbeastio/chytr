/**
 * Entity resolution helper for ingestion contact-creation paths.
 * Checks search_entities for a fuzzy name match (via search_entities_resolve RPC) before
 * a new contact is created, and writes a merge_proposal approval when a high-confidence
 * match is found against a promoted entity.
 *
 * Design invariants:
 * - New contact is ALWAYS created regardless of a match (activity linkage requires a real row).
 * - All functions are safe: errors are caught and logged, never re-thrown to callers.
 * - Threshold: similarity >= 0.85 AND entity must be promoted (record_id set).
 * - Names <= 3 chars or containing "@" are skipped (insufficient signal).
 * - Self-match guard: a DB trigger inserts the new contact's own search_entities row
 *   (record_id = the new contact) synchronously on contact insert, BEFORE the caller
 *   runs this name match — so the new contact's own just-created search_entities row is
 *   a real, promoted candidate for its own name and would otherwise "match" itself.
 *   `checkEntityNameMatch` takes an `excludeRecordId` (the new contact's id) and returns
 *   null if the top candidate's backing record_id equals it; `writeMergeProposal` refuses
 *   to insert a proposal whose candidate record_id equals its own new_contact_id, as a
 *   second, independent gate.
 */
import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { toNumberVector384 } from "./embeddingVec.ts";

const EMBED_MODEL = "gte-small";
// Threshold for writing a merge_proposal on name match during contact ingestion.
// Locked at 0.85 per Brief 1.5 §D2. Above 0.85 catches "Pete changed jobs" cases
// without flooding the queue. Tune by changing this constant + redeploy; do not
// promote to config until we have >30 days of merge_proposal data showing real
// true-positive rate. Ref: Q3 decision in brief-15 session 2026-05-12.
const MERGE_SIMILARITY_MIN = 0.85;
const EMBED_TIMEOUT_MS = 15_000;

type SearchEntityCandidate = {
  id: string;
  entity_type: string;
  canonical_name: string;
  aliases: string[];
  similarity: number;
};

/**
 * Returns the best promoted contact entity matching fullName at >= 0.85 similarity, or null.
 * Safe: never throws; all errors logged.
 *
 * @param excludeRecordId - Optional: the record_id (contact id) to exclude from candidacy.
 *   Pass the id of a contact just created in this same call so its own freshly-inserted
 *   search_entities row (record_id === excludeRecordId) can never be returned as a match
 *   for itself. Omit only when there is genuinely no "self" to exclude.
 */
export async function checkEntityNameMatch(
  sb: SupabaseClient,
  fullName: string,
  ownerUserId: string,
  excludeRecordId?: string | null,
): Promise<SearchEntityCandidate | null> {
  const name = fullName.trim();
  if (name.length <= 3 || name.includes("@")) return null;

  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), EMBED_TIMEOUT_MS);
    let embedding: number[];
    try {
      const session = new Supabase.ai.Session(EMBED_MODEL);
      const raw = await session.run(name, { mean_pool: true, normalize: true });
      embedding = toNumberVector384(raw);
    } finally {
      clearTimeout(t);
    }

    const { data, error } = await sb.rpc("search_entities_resolve", {
      p_name: name,
      p_name_embedding: embedding,
      p_limit: 3,
      p_owner_user_id: ownerUserId,
    });

    if (error) {
      console.error(JSON.stringify({ evt: "entity_name_match_rpc_err", error: error.message }));
      return null;
    }

    const contacts = ((data as SearchEntityCandidate[]) ?? []).filter(
      (c) => c.entity_type === "contact" && c.similarity >= MERGE_SIMILARITY_MIN,
    );
    if (contacts.length === 0) return null;

    // Walk candidates best-first (already ordered by similarity DESC from the RPC) and
    // return the first one that is both promoted AND not the record we're excluding
    // (self-match guard — see the module header comment). Do NOT just check contacts[0]:
    // the top hit is often the caller's own just-inserted search_entities row.
    for (const candidate of contacts) {
      // Confirm candidate is promoted (linked to a real contact record), not a bare mention
      const { data: entityRow } = await sb
        .from("search_entities")
        .select("record_id, status")
        .eq("id", candidate.id)
        .maybeSingle();

      const row = entityRow as { record_id?: string | null; status?: string } | null;
      if (!row?.record_id || row.status !== "promoted") continue;
      if (excludeRecordId && row.record_id === excludeRecordId) continue;

      return candidate;
    }

    return null;
  } catch (e) {
    console.error(JSON.stringify({
      evt: "entity_name_match_err",
      error: e instanceof Error ? e.message : String(e),
    }));
    return null;
  }
}

/** T#######: card title for an ingestion name-match merge proposal. */
export function mergeProposalTitle(who: string, candidateName: string): string {
  return `Merge? ${who} → ${candidateName || "existing entity"}`;
}

/** T#######: one-line card summary for an ingestion name-match merge proposal. */
export function mergeProposalSummary(opts: {
  newContactEmail: string;
  newContactName: string | null;
  candidateCanonicalName: string;
  similarity: number;
}): string {
  const pct = Number.isFinite(opts.similarity) ? `${Math.round(opts.similarity * 100)}%` : "unknown";
  const who = opts.newContactName?.trim()
    ? `${opts.newContactName.trim()} <${opts.newContactEmail}>`
    : opts.newContactEmail;
  return `Ingestion created contact ${who}; name matches existing "${opts.candidateCanonicalName}" (similarity ${pct}). Approve to merge, reject to keep separate.`;
}

/**
 * Inserts a merge_proposal approval linking a new contact to an existing entity.
 * Fire-and-forget: errors are logged but not re-thrown.
 *
 * Belt-and-suspenders self-match guard: independent of `checkEntityNameMatch`'s own
 * exclusion, this re-resolves `candidateEntityId`'s backing `record_id` and refuses to
 * insert a proposal whenever it equals `newContactId` — so a self-match can never persist
 * as an approval row even if the caller/matcher regresses.
 */
export async function writeMergeProposal(
  sb: SupabaseClient,
  opts: {
    newContactId: string;
    newContactEmail: string;
    newContactName: string | null;
    candidateEntityId: string;
    candidateCanonicalName: string;
    similarity: number;
    ownerUserId: string;
  },
): Promise<void> {
  try {
    const { data: candidateRow, error: lookupErr } = await sb
      .from("search_entities")
      .select("record_id")
      .eq("id", opts.candidateEntityId)
      .maybeSingle();

    if (lookupErr) {
      console.error(JSON.stringify({
        evt: "merge_proposal_candidate_lookup_err",
        error: lookupErr.message,
      }));
      return;
    }

    const candidateRecordId = (candidateRow as { record_id?: string | null } | null)?.record_id;
    if (candidateRecordId && candidateRecordId === opts.newContactId) {
      console.error(JSON.stringify({
        evt: "merge_proposal_self_match_skipped",
        new_contact_id: opts.newContactId,
        candidate_entity_id: opts.candidateEntityId,
      }));
      return;
    }

    // T#######: every pending card carries a title + summary (approvals_require_title
    // refuses untitled inserts). These cards used to land with neither.
    const who = opts.newContactName?.trim() || opts.newContactEmail || "new contact";
    const { error } = await sb.from("approvals").insert({
      item_type: "merge_proposal",
      item_id: opts.newContactId,
      title: mergeProposalTitle(who, opts.candidateCanonicalName),
      summary: mergeProposalSummary(opts),
      item_snapshot: {
        new_contact_id: opts.newContactId,
        new_contact_email: opts.newContactEmail,
        new_contact_name: opts.newContactName,
        candidate_entity_id: opts.candidateEntityId,
        candidate_canonical_name: opts.candidateCanonicalName,
        similarity: opts.similarity,
        source: "ingestion_name_match",
      },
      requested_by: "ingestion",
      assigned_to: "human",
      owner_user_id: opts.ownerUserId,
      proposed_payload: {},
    } as never);

    if (error) {
      console.error(JSON.stringify({ evt: "merge_proposal_write_err", error: error.message }));
    }
  } catch (e) {
    console.error(JSON.stringify({
      evt: "merge_proposal_write_err",
      error: e instanceof Error ? e.message : String(e),
    }));
  }
}
