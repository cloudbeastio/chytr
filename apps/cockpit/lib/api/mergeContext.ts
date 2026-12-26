/**
 * merge_proposal review resolution — server-side seam shared by
 * `GET  /cockpit/api/approvals/[id]/merge-context` (render the side-by-side) and
 * `POST /cockpit/api/approvals/[id]/merge-approve` (re-resolve + validate before
 * the single approve UPDATE), so the ids the client picked are always checked
 * against a fresh resolution — never trusted blindly.
 *
 * merge_proposal rows (Stage-2 activity processor, `source:'ingestion_name_match'`):
 *   item_id       = the NEW contact's uuid
 *   item_snapshot = { new_contact_id, new_contact_email, new_contact_name,
 *                     candidate_entity_id, candidate_canonical_name, similarity, source }
 * IMPORTANT: `candidate_entity_id` is a `public.search_entities` id, NOT a
 * contacts/accounts id — the underlying record is reached via
 * `search_entities.record_table/record_id`. Today's producers only mint contact
 * proposals, but the resolution is table-generic off `record_table` so account
 * proposals slot in without a change here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Approval } from "@/lib/types";

type Sb = SupabaseClient;

/** Tables a merge proposal can resolve to (must stay in lockstep with the DB
 * lane's `entity_merge` on_approve trigger — the contract's `record_table`). */
export const MERGE_RECORD_TABLES = ["contacts", "accounts"] as const;
export type MergeRecordTable = (typeof MERGE_RECORD_TABLES)[number];

export function isMergeRecordTable(v: unknown): v is MergeRecordTable {
  return typeof v === "string" && (MERGE_RECORD_TABLES as readonly string[]).includes(v);
}

/** Ordered field set shown in the two-column comparison, per table.
 * `aliases` and (contacts) `account_name` are attached separately below —
 * deliberately NOT selected off the record table (aliases columns land in a
 * same-branch migration that may not be applied yet; a bad select 400s the
 * whole row — same caveat as `fkWikiMeta` in lib/cbmainOps.ts). */
const MERGE_CFG: Record<
  MergeRecordTable,
  {
    select: string;
    nameCol: string;
    fieldOrder: { key: string; label: string }[];
  }
> = {
  contacts: {
    select:
      "id,full_name,first_name,last_name,email,title,location,linkedin_url,account_id,summary,lifecycle_stage,updated_at,created_at",
    nameCol: "full_name",
    fieldOrder: [
      { key: "full_name", label: "Full name" },
      { key: "first_name", label: "First name" },
      { key: "last_name", label: "Last name" },
      { key: "email", label: "Email" },
      { key: "title", label: "Title" },
      { key: "location", label: "Location" },
      { key: "linkedin_url", label: "LinkedIn" },
      { key: "lifecycle_stage", label: "Lifecycle" },
      { key: "account_name", label: "Account" },
      { key: "aliases", label: "Aliases" },
      { key: "summary", label: "Summary" },
      { key: "created_at", label: "Created" },
      { key: "updated_at", label: "Updated" },
    ],
  },
  accounts: {
    select:
      "id,name,domain,website,industry,headquarters_city,headquarters_country,lifecycle_stage,summary,updated_at,created_at",
    nameCol: "name",
    fieldOrder: [
      { key: "name", label: "Name" },
      { key: "domain", label: "Domain" },
      { key: "website", label: "Website" },
      { key: "industry", label: "Industry" },
      { key: "headquarters_city", label: "HQ city" },
      { key: "headquarters_country", label: "HQ country" },
      { key: "lifecycle_stage", label: "Lifecycle" },
      { key: "aliases", label: "Aliases" },
      { key: "summary", label: "Summary" },
      { key: "created_at", label: "Created" },
      { key: "updated_at", label: "Updated" },
    ],
  },
};

export type MergeSide = {
  id: string;
  name: string | null;
  fields: Record<string, unknown>;
};

export type MergeContext = {
  record_table: MergeRecordTable | null;
  /** Side A — the NEW record the ingestion just minted. */
  left: MergeSide | null;
  /** Side B — the candidate's underlying contacts/accounts row. */
  right: MergeSide | null;
  field_order: { key: string; label: string }[];
  similarity: number | null;
  candidate: {
    search_entity_id: string;
    canonical_name: string | null;
    status: string | null;
  } | null;
  /** Non-null → there is nothing mergeable (candidate gone / record deleted /
   * both sides the same row). The UI shows the message and disables approve —
   * reject or dismiss instead. */
  degenerate: { code: string; message: string } | null;
};

const APPROVAL_SELECT =
  "id, item_type, item_id, status, title, summary, metadata, item_snapshot, wiki_source_path, owner_user_id, created_at";

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

/** Load the approval row (any status — the GET renders decided rows read-only;
 * merge-approve re-checks `pending` itself). Throws "not_found" /
 * "not_merge_proposal" for the routes to map to 404/400. */
export async function loadMergeApproval(sb: Sb, id: string): Promise<Approval> {
  const { data, error } = await sb
    .from("approvals")
    .select(APPROVAL_SELECT)
    .eq("id", id)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "load approval failed"));
  if (!data) throw new Error("not_found");
  const approval = data as Approval;
  if (approval.item_type !== "merge_proposal") throw new Error("not_merge_proposal");
  return approval;
}

function degenerateCtx(
  code: string,
  message: string,
  partial: Partial<MergeContext> = {},
): MergeContext {
  return {
    record_table: null,
    left: null,
    right: null,
    field_order: [],
    similarity: null,
    candidate: null,
    ...partial,
    degenerate: { code, message },
  };
}

async function fetchSide(
  sb: Sb,
  table: MergeRecordTable,
  id: string,
): Promise<MergeSide | null> {
  const cfg = MERGE_CFG[table];
  const { data, error } = await sb
    .from(table)
    .select(cfg.select)
    .eq("id", id)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, `load ${table} row failed`));
  if (!data) return null;
  const row = data as unknown as Record<string, unknown>;
  const name = row[cfg.nameCol];
  return {
    id: String(row.id),
    name: typeof name === "string" && name.trim() ? name : null,
    fields: row,
  };
}

/** Best-effort alias attach from search_entities (the durable alias home —
 * see the field-select caveat on MERGE_CFG). Never load-bearing. */
async function attachAliases(
  sb: Sb,
  table: MergeRecordTable,
  sides: MergeSide[],
): Promise<void> {
  if (!sides.length) return;
  const { data, error } = await sb
    .from("search_entities")
    .select("record_id,aliases")
    .eq("record_table", table)
    .in("record_id", sides.map((s) => s.id));
  if (error || !data) return;
  const byRecord = new Map<string, unknown>();
  for (const row of data as { record_id: string | null; aliases: unknown }[]) {
    if (row.record_id) byRecord.set(String(row.record_id), row.aliases);
  }
  for (const side of sides) {
    const aliases = byRecord.get(side.id);
    if (Array.isArray(aliases) && aliases.length) side.fields.aliases = aliases;
  }
}

/** Resolve `account_id` → account name on both contact sides (one query). */
async function attachAccountNames(sb: Sb, sides: MergeSide[]): Promise<void> {
  const ids = [
    ...new Set(
      sides
        .map((s) => s.fields.account_id)
        .filter((v): v is string => typeof v === "string" && Boolean(v.trim())),
    ),
  ];
  if (!ids.length) return;
  const { data, error } = await sb.from("accounts").select("id,name").in("id", ids);
  if (error || !data) return;
  const names = new Map(
    (data as { id: string; name: string | null }[]).map((r) => [String(r.id), r.name]),
  );
  for (const side of sides) {
    const accountId = side.fields.account_id;
    if (typeof accountId === "string" && names.has(accountId)) {
      side.fields.account_name = names.get(accountId) ?? null;
    }
  }
}

/**
 * Resolve BOTH sides of a merge proposal to full entity rows.
 *   Side A (left)  = item_snapshot.new_contact_id (fallback: item_id) in the
 *                    candidate's record_table.
 *   Side B (right) = item_snapshot.candidate_entity_id → search_entities →
 *                    its record_table/record_id row.
 * Degenerate cases come back as `degenerate` (never a throw) so the UI can
 * show "nothing to merge — reject or dismiss instead".
 */
export async function resolveMergeContext(sb: Sb, approval: Approval): Promise<MergeContext> {
  const snap = (approval.item_snapshot || {}) as Record<string, unknown>;
  const similarity = typeof snap.similarity === "number" ? snap.similarity : null;
  const newRecordId =
    (typeof snap.new_contact_id === "string" && snap.new_contact_id.trim()) ||
    (typeof approval.item_id === "string" && approval.item_id.trim()) ||
    null;
  const candidateEntityId =
    typeof snap.candidate_entity_id === "string" && snap.candidate_entity_id.trim()
      ? snap.candidate_entity_id.trim()
      : null;

  if (!candidateEntityId) {
    return degenerateCtx(
      "no_candidate",
      "This proposal carries no candidate entity id — nothing to merge; reject or dismiss instead.",
      { similarity },
    );
  }

  const { data: se, error: seErr } = await sb
    .from("search_entities")
    .select("id,record_table,record_id,canonical_name,aliases,status")
    .eq("id", candidateEntityId)
    .limit(1)
    .maybeSingle();
  if (seErr) throw new Error(errMsg(seErr, "load search_entities candidate failed"));
  if (!se) {
    return degenerateCtx(
      "candidate_gone",
      "The candidate search entity no longer exists — nothing to merge; reject or dismiss instead.",
      { similarity },
    );
  }
  const seRow = se as {
    id: string;
    record_table: string | null;
    record_id: string | null;
    canonical_name: string | null;
    status: string | null;
  };
  const candidate = {
    search_entity_id: String(seRow.id),
    canonical_name: seRow.canonical_name ?? null,
    status: seRow.status ?? null,
  };

  if (!isMergeRecordTable(seRow.record_table)) {
    return degenerateCtx(
      "unsupported_table",
      `Candidate resolves to unsupported record_table "${seRow.record_table ?? "null"}" — only ${MERGE_RECORD_TABLES.join(", ")} merge here.`,
      { similarity, candidate },
    );
  }
  const recordTable = seRow.record_table;
  const fieldOrder = MERGE_CFG[recordTable].fieldOrder;

  if (!seRow.record_id) {
    return degenerateCtx(
      "candidate_unpromoted",
      "The candidate search entity has no underlying record (record_id is empty) — nothing to merge; reject or dismiss instead.",
      { record_table: recordTable, field_order: fieldOrder, similarity, candidate },
    );
  }
  if (!newRecordId) {
    return degenerateCtx(
      "no_new_record_id",
      "This proposal carries no new-record id — nothing to merge; reject or dismiss instead.",
      { record_table: recordTable, field_order: fieldOrder, similarity, candidate },
    );
  }
  if (seRow.record_id === newRecordId) {
    return degenerateCtx(
      "same_record",
      "Both sides resolve to the SAME record — nothing to merge; reject or dismiss instead.",
      { record_table: recordTable, field_order: fieldOrder, similarity, candidate },
    );
  }

  const [left, right] = await Promise.all([
    fetchSide(sb, recordTable, newRecordId),
    fetchSide(sb, recordTable, seRow.record_id),
  ]);
  if (!left || !right) {
    const gone = !left
      ? "The NEW record has been deleted"
      : "The candidate's underlying record has been deleted";
    return degenerateCtx(
      !left ? "new_record_gone" : "candidate_record_gone",
      `${gone} — nothing to merge; reject or dismiss instead.`,
      {
        record_table: recordTable,
        field_order: fieldOrder,
        similarity,
        candidate,
        left,
        right,
      },
    );
  }

  const sides = [left, right];
  await attachAliases(sb, recordTable, sides);
  if (recordTable === "contacts") await attachAccountNames(sb, sides);

  return {
    record_table: recordTable,
    left,
    right,
    field_order: fieldOrder,
    similarity,
    candidate,
    degenerate: null,
  };
}
