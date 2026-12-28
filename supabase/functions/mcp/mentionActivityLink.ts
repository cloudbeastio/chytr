// T####### — the piecemeal meeting path. `mention_add` records a mention; the
// app (Activities, the account and contact drawers) reads activity_account_links
// and activity_contact_links, which only the single check-in wrote. This writes
// the link for a mention that names an exact CRM account or contact.
//
// Rules:
//  - Only `account` and `contact` mentions. Anything else is a mention only.
//  - The id must resolve to a real row: the record id itself, or a
//    search_entities id whose record is in that table. Never a guess.
//  - Owner: the activity's owner, else the caller. No owner, no link (the
//    column is NOT NULL and an ownerless link would be invisible to its person).
//  - ON CONFLICT DO NOTHING: an existing link (a check-in, a human) is kept.
//  - Never throws. The mention is already saved; a link failure is reported.

type Row = Record<string, unknown>;
type Result<T> = { data: T | null; error: { message?: string } | null };
/** The slice of supabase-js this helper uses (a test passes a fake). */
export interface LinkDb {
  from(table: string): {
    select(cols: string): { eq(col: string, v: string): { maybeSingle(): PromiseLike<Result<Row>> } };
    upsert(row: Row, opts: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<{ error: { message?: string } | null }>;
  };
}

export type MentionLinkResult = {
  link_written: boolean;
  link_table?: string;
  link_skipped_reason?: string;
};

const KINDS: Record<string, { table: string; records: string; column: string }> = {
  account: { table: "activity_account_links", records: "accounts", column: "account_id" },
  contact: { table: "activity_contact_links", records: "contacts", column: "contact_id" },
};

export async function writeMentionActivityLink(
  db: LinkDb,
  p: { activityId: string; entityType: string; entityId: string; mentionId: string; callerUserId: string | null },
): Promise<MentionLinkResult> {
  const kind = KINDS[p.entityType.trim().toLowerCase()];
  if (!kind) return { link_written: false, link_skipped_reason: "entity_type_has_no_activity_link" };
  try {
    let recordId: string | null = null;
    const direct = await db.from(kind.records).select("id").eq("id", p.entityId).maybeSingle();
    if (direct.data?.id) recordId = String(direct.data.id);
    else {
      const se = await db.from("search_entities").select("record_table, record_id").eq("id", p.entityId).maybeSingle();
      if (se.data?.record_table === kind.records && se.data?.record_id) recordId = String(se.data.record_id);
    }
    if (!recordId) return { link_written: false, link_skipped_reason: `no_${kind.records}_row_for_entity_id` };

    const act = await db.from("activities").select("id, owner_user_id").eq("id", p.activityId).maybeSingle();
    if (!act.data?.id) return { link_written: false, link_skipped_reason: "activity_not_found" };
    const owner = (act.data.owner_user_id as string | null) ?? p.callerUserId;
    if (!owner) return { link_written: false, link_skipped_reason: "no_owner_for_link" };

    const { error } = await db.from(kind.table).upsert(
      {
        activity_id: p.activityId,
        [kind.column]: recordId,
        owner_user_id: owner,
        confidence: 1,
        link_source: "manual",
        promoted_from: p.mentionId,
      },
      { onConflict: `activity_id,${kind.column}`, ignoreDuplicates: true },
    );
    if (error) return { link_written: false, link_table: kind.table, link_skipped_reason: `link_write_failed: ${error.message ?? "unknown"}` };
    return { link_written: true, link_table: kind.table };
  } catch (e) {
    return { link_written: false, link_skipped_reason: `link_write_failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
