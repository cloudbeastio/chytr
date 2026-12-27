/**
 * T####### — pure helpers for the list-compare meeting sync. Dependency-free
 * (no npm:/Deno imports) so `node --test` imports it directly.
 *
 * Design: (internal design doc) §1.
 */

import type { MeetingCandidate } from "./notionMeetingReadiness.ts";

/** Mirror of SQL public.meeting_name_is_generic (meeting_title_key in a fixed set). */
export const GENERIC_MEETING_KEYS = new Set([
  "", "meeting", "newmeeting", "untitled", "untitledmeeting", "meetingnotes",
  "notes", "newpage", "untitledpage", "meetingnotestemplate", "emptymeetingnotestemplate",
]);

export function meetingTitleKey(name: string | null | undefined): string {
  return String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function isGenericMeetingName(name: string | null | undefined): boolean {
  return GENERIC_MEETING_KEYS.has(meetingTitleKey(name));
}

export function plainNotionId(id: string): string {
  return String(id ?? "").trim().replace(/-/g, "").toLowerCase();
}

type RichText = { plain_text?: string };
type Block = Record<string, unknown> & { id?: string; type?: string; has_children?: boolean };

export function richTextPlain(arr: unknown): string {
  return Array.isArray(arr) ? (arr as RichText[]).map((r) => r?.plain_text ?? "").join("") : "";
}

/** The text a block shows (paragraph, bullets, headings, to-do, quote, callout ...). */
export function blockText(block: Block): string {
  const t = block?.type;
  if (!t) return "";
  const body = block[t] as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object") return "";
  return richTextPlain(body.rich_text ?? body.title ?? body.text);
}

export const MEETING_BLOCK_TYPES = ["meeting_notes", "transcription"] as const;

export type MeetingBlockInfo = {
  status: "ok" | "no_meeting_block" | "unsupported";
  /**
   * T#######: the meeting-notes block's own id. Notion shows this block as a
   * page (the row's `view-url`), and the 12/01 backfill (T#######) saved some
   * meetings under this id instead of the database row's page id.
   */
  blockId: string | null;
  title: string | null;
  childIds: { summary?: string; notes?: string; transcript?: string };
};

/**
 * Find the AI Notetaker block among a page's top-level blocks. Accepts the
 * `meeting_notes` and `transcription` type names. `unsupported` when the API
 * version in use hides it (type "unsupported" and no meeting block).
 */
export function findMeetingNotesBlock(blocks: Block[]): MeetingBlockInfo {
  for (const b of blocks ?? []) {
    if (b?.type && (MEETING_BLOCK_TYPES as readonly string[]).includes(b.type)) {
      const body = (b[b.type] ?? {}) as Record<string, unknown>;
      const children = (body.children ?? {}) as Record<string, unknown>;
      const title = richTextPlain(body.title).trim() || null;
      return {
        status: "ok",
        blockId: typeof b.id === "string" && b.id ? b.id : null,
        title,
        childIds: {
          summary: typeof children.summary_block_id === "string" ? children.summary_block_id : undefined,
          notes: typeof children.notes_block_id === "string" ? children.notes_block_id : undefined,
          transcript: typeof children.transcript_block_id === "string" ? children.transcript_block_id : undefined,
        },
      };
    }
  }
  const anyUnsupported = (blocks ?? []).some((b) => b?.type === "unsupported");
  return { status: anyUnsupported ? "unsupported" : "no_meeting_block", blockId: null, title: null, childIds: {} };
}

export type KnownPage = {
  notion_page_id: string;
  activity_id: string | null;
  tombstone: boolean;
  extracted: boolean;
  content_hash: string | null;
  /**
   * T#######: which activity key matched. 'row_alias' = the activity holds the
   * meeting under its block id and carries this row id in
   * raw_payload.notion_row_page_id. Absent on older function versions.
   */
  matched_via?: "source_id" | "raw_notion_page_id" | "row_alias" | null;
};

/**
 * T#######: a page titled "VOID" (or "VOID …") is a tombstone the user left in
 * the Notion database. Never saved.
 */
export function isVoidMeetingName(name: string | null | undefined): boolean {
  return /^\s*void\b/i.test(String(name ?? ""));
}

export type ListComparePlan = {
  toSave: MeetingCandidate[];        // ready, no activity — newest first
  toRefresh: MeetingCandidate[];     // ready, activity exists, Summary hash changed
  alreadyPresent: number;
  knownViaBlock: number;             // T#######: present under the meeting-notes block id
  voided: number;                    // T#######: titled VOID, skipped
  tombstones: number;
  unready: { no_summary: number; settling: number; no_last_edited: number };
};

/**
 * Pure. `classified` must already be sorted newest first. A ready page whose
 * plain id is not in `known` (or known with no activity) is missing → save —
 * unless (T#######) its meeting-notes block id, from `blockIds` (row plain id →
 * block plain id), is known: then the meeting is already saved under the block
 * id and the row counts as present. A note matched through its block id (or
 * the stamped row alias) is never refreshed: notion_meeting_ingest_upsert keys
 * on the row id it is given and would save a duplicate.
 */
export function planListCompare(
  classified: MeetingCandidate[],
  known: Map<string, KnownPage>,
  hashes: Map<string, string | null>,
  blockIds: Map<string, string> = new Map(),
): ListComparePlan {
  const plan: ListComparePlan = {
    toSave: [], toRefresh: [], alreadyPresent: 0, knownViaBlock: 0, voided: 0, tombstones: 0,
    unready: { no_summary: 0, settling: 0, no_last_edited: 0 },
  };
  const seen = new Set<string>();
  for (const c of classified) {
    const plain = plainNotionId(c.notionPageId);
    if (seen.has(plain)) continue;
    seen.add(plain);
    if (!c.ready) {
      plan.unready[c.reason as keyof ListComparePlan["unready"]] += 1;
      continue;
    }
    if (isVoidMeetingName(c.title)) {
      plan.voided += 1;
      continue;
    }
    let k = known.get(plain);
    let viaBlock = false;
    if (!k || !k.activity_id) {
      const block = blockIds.get(plain);
      const kb = block && block !== plain ? known.get(block) : undefined;
      if (kb && kb.activity_id) {
        k = kb;
        viaBlock = true;
      } else {
        plan.toSave.push(c);
        continue;
      }
    } else if (k.matched_via === "row_alias") {
      viaBlock = true;
    }
    if (k.tombstone) {
      plan.tombstones += 1;
      continue;
    }
    if (viaBlock) {
      plan.knownViaBlock += 1;
      plan.alreadyPresent += 1;
      continue;
    }
    const h = hashes.get(plain) ?? null;
    if (h && k.content_hash && h !== k.content_hash) plan.toRefresh.push(c);
    else plan.alreadyPresent += 1;
  }
  return plan;
}

/**
 * The occurred_at to store: the Notion Date when it carries a time; else the
 * page created time (a date-only Date cast to timestamptz is midnight UTC —
 * the previous day in Pacific); else the bare date.
 */
export function occurredAtFor(c: Pick<MeetingCandidate, "occurredAt" | "createdTime">): string | null {
  const d = c.occurredAt;
  if (d && /T|:/.test(d)) return d;
  return c.createdTime ?? d ?? null;
}
