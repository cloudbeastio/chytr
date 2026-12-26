/**
 * Per-meeting lifecycle for the Cockpit timeline card.
 * the operator wants decision-first order: approvals → actions → DB updates →
 * entities → notes → brief → invite. This module only loads + shapes data.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  RelatedWork,
  RelatedWorkApproval,
  RelatedWorkTask,
} from "@/lib/relatedWork";
import {
  extractExecutiveSummary,
  formatPacificRange,
  formatPacificWhen,
} from "@/lib/timelineFormat";

export type MeetingInvite = {
  what: string | null;
  when: string | null;
  where: string | null;
  attendees: string[];
  html_link: string | null;
};

export type MeetingDoc = {
  title: string | null;
  summary: string | null;
  body: string | null;
  wiki_path: string | null;
};

export type DbUpdateRow = {
  kind: "created" | "updated" | "linked" | "flagged" | "note" | "card";
  label: string;
  detail: string | null;
};

export type LifecycleRelated = {
  type?: string;
  id?: string;
  name?: string;
  label?: string;
  wiki_path?: string;
};

export type MeetingLifecycle = {
  invite: MeetingInvite | null;
  brief: MeetingDoc | null;
  notes: MeetingDoc | null;
  transcript: string | null;
  related: LifecycleRelated[];
  db_updates: DbUpdateRow[];
  tasks: RelatedWorkTask[];
  approvals: RelatedWorkApproval[];
};

export const EMPTY_LIFECYCLE: MeetingLifecycle = {
  invite: null,
  brief: null,
  notes: null,
  transcript: null,
  related: [],
  db_updates: [],
  tasks: [],
  approvals: [],
};

export type LifecycleSourceItem = {
  id: string;
  type?: string | null;
  source_id?: string | null;
  occurred_at?: string | null;
  summary?: string | null;
  content_preview?: string | null;
  executive_summary?: string | null;
  metadata?: Record<string, unknown> | null;
  related?: LifecycleRelated[] | null;
  work?: RelatedWork | null;
};

export type LifecycleFusedIn = {
  occurred_at: string | null;
  title: string;
  gap_event_id?: string | null;
  brief: { activity_id: string; wiki_path: string | null } | null;
  meeting: { activity_id: string; wiki_path: string | null } | null;
};

type ActRow = {
  id: string;
  type: string | null;
  source_id: string | null;
  occurred_at: string | null;
  summary: string | null;
  content: string | null;
  raw_payload: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function timeKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toISOString();
}

function calDate(v: unknown): string | null {
  if (typeof v === "string") return str(v);
  const rec = asRecord(v);
  return str(rec.dateTime) || str(rec.date);
}

function collectEventIds(
  item: LifecycleSourceItem | undefined,
  into: Set<string>,
): void {
  if (!item) return;
  const meta = item.metadata || {};
  for (const cand of [
    item.source_id,
    str(meta.event_id),
    str(asRecord(meta.wiki_sync).event_id),
  ]) {
    if (cand) into.add(cand);
  }
  for (const h of asArray(meta.event_id_history)) {
    const id = str(h);
    if (id) into.add(id);
  }
}

function extractLine(text: string, re: RegExp): string | null {
  const m = text.match(re);
  return str(m?.[1] || null);
}

function extractMeetUrl(text: string): string | null {
  const m = text.match(
    /https?:\/\/(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com)[^\s)<>"]+/i,
  );
  return m?.[0] || null;
}

function parseAttendees(
  content: string,
  payload: Record<string, unknown>,
  meta: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  for (const a of asArray(payload.attendees)) {
    const rec = asRecord(a);
    const email = str(rec.email);
    const name = str(rec.displayName);
    if (name && email) push(`${name} <${email}>`);
    else if (email) push(email);
    else if (name) push(name);
  }
  for (const a of asArray(meta.attendees)) {
    if (typeof a === "string") push(a);
  }
  const line = extractLine(content, /^Attendees:\s*(.+)$/im);
  if (line) {
    for (const part of line.split(/,(?![^<]*>)/)) push(part);
  }
  return out.slice(0, 16);
}

function conferenceWhere(payload: Record<string, unknown>): string | null {
  return (
    str(payload.location) ||
    str(payload.hangoutLink) ||
    str(payload.hangout_link) ||
    str(asRecord(payload.conferenceData).conferenceId) ||
    null
  );
}

export function inviteFromCalendar(
  cal: ActRow | undefined,
  fallbackWhat: string | null,
  fallbackWhen: string | null,
  itemMeta?: Record<string, unknown> | null,
): MeetingInvite | null {
  const payload = asRecord(cal?.raw_payload);
  const content = cal?.content || "";
  const meta = itemMeta || asRecord(cal?.metadata);
  const what = str(cal?.summary) || fallbackWhat;
  const start =
    calDate(payload.start) || str(cal?.occurred_at) || fallbackWhen;
  const end = calDate(payload.end) || str(meta.end) || str(meta.start);
  const when =
    formatPacificRange(start, end && end !== start ? end : null) ||
    formatPacificWhen(fallbackWhen);
  const where =
    conferenceWhere(payload) ||
    extractLine(content, /^Location:\s*(.+)$/im) ||
    extractLine(content, /^Where:\s*(.+)$/im) ||
    extractMeetUrl(content) ||
    str(payload.html_link) ||
    str(payload.htmlLink);
  const attendees = parseAttendees(content, payload, meta);
  const html_link = str(payload.html_link) || str(payload.htmlLink);
  if (!what && !when && !where && !attendees.length && !html_link) return null;
  return { what, when, where, attendees, html_link };
}

function extractSection(content: string, titles: string[]): string | null {
  const text = content.replace(/\r\n/g, "\n");
  for (const title of titles) {
    const re = new RegExp(
      `(?:^|\\n)##\\s*${title}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|\\n#\\s|$)`,
      "i",
    );
    const m = text.match(re);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return null;
}

function splitNotesAndTranscript(content: string | null): {
  notes: string | null;
  transcript: string | null;
} {
  if (!content || !content.trim()) return { notes: null, transcript: null };
  const transcript = extractSection(content, [
    "Transcript",
    "Meeting transcript",
    "Recording transcript",
  ]);
  const notes =
    extractSection(content, [
      "Notes",
      "Meeting notes",
      "Recap",
      "Minutes",
      "Discussion",
    ]) ||
    (transcript
      ? content.replace(transcript, "").replace(/##\s*Transcript\b.*/i, "").trim()
      : content.trim());
  return { notes: notes || null, transcript };
}

function docFromActivity(
  act: ActRow | undefined,
  item: LifecycleSourceItem | undefined,
  wikiPath: string | null,
): MeetingDoc | null {
  if (!act && !item) return null;
  const content = act?.content || item?.content_preview || "";
  const summary =
    item?.executive_summary || extractExecutiveSummary(content) || null;
  const title = str(item?.summary) || str(act?.summary);
  if (!title && !summary && !content && !wikiPath) return null;
  return {
    title,
    summary,
    body: content || null,
    wiki_path: wikiPath,
  };
}

function tableLabel(table: string): string {
  const t = table.replace(/s$/, "");
  return t.replace(/_/g, " ");
}

export function dbUpdatesFromCheckin(summary: unknown): DbUpdateRow[] {
  const rec = asRecord(summary);
  const rows: DbUpdateRow[] = [];
  const grouped = new Map<string, { table: string; id: string; fields: string[] }>();
  for (const raw of asArray(rec.applied_fields)) {
    const f = asRecord(raw);
    const table = str(f.table) || "record";
    const id = str(f.id) || "";
    const field = str(f.field) || "field";
    const key = `${table}:${id}`;
    const g = grouped.get(key) || { table, id, fields: [] };
    g.fields.push(field);
    grouped.set(key, g);
  }
  for (const g of grouped.values()) {
    rows.push({
      kind: "updated",
      label: `${tableLabel(g.table)} updated`,
      detail: g.fields.slice(0, 8).join(", "),
    });
  }
  if (rec.activity_inserted === true) {
    rows.push({
      kind: "created",
      label: "Meeting activity created",
      detail: null,
    });
  }
  const links = Number(rec.links_created || 0);
  if (links > 0) {
    rows.push({
      kind: "linked",
      label: `${links} link${links === 1 ? "" : "s"} written`,
      detail: null,
    });
  }
  const notes = Number(rec.notes_created || 0);
  if (notes > 0) {
    rows.push({
      kind: "note",
      label: `${notes} entity note${notes === 1 ? "" : "s"} added`,
      detail: null,
    });
  }
  const flags = Number(rec.flags_created || 0);
  if (flags > 0) {
    rows.push({
      kind: "flagged",
      label: `${flags} flag${flags === 1 ? "" : "s"} queued`,
      detail: "needs the operator review",
    });
  }
  for (const raw of asArray(rec.cards_minted)) {
    const c = asRecord(raw);
    const title =
      str(c.title) || str(c.item_type) || str(asRecord(c.card).item_type);
    if (!title) continue;
    rows.push({
      kind: "card",
      label: title.replace(/_/g, " "),
      detail: str(c.id),
    });
  }
  return rows.slice(0, 20);
}

async function fetchActivities(
  sb: SupabaseClient,
  ids: string[],
): Promise<Map<string, ActRow>> {
  const out = new Map<string, ActRow>();
  if (!ids.length) return out;
  const { data, error } = await sb
    .from("activities")
    .select("id,type,source_id,occurred_at,summary,content,raw_payload,metadata")
    .in("id", ids.slice(0, 200));
  if (error) {
    console.error("timeline.lifecycle.activities", error.message);
    return out;
  }
  for (const row of data || []) {
    const rec = row as ActRow;
    if (rec.id) out.set(String(rec.id), rec);
  }
  return out;
}

async function fetchCalendarByTime(
  sb: SupabaseClient,
  timestamps: string[],
): Promise<Map<string, ActRow[]>> {
  const out = new Map<string, ActRow[]>();
  const stamps = [...new Set(timestamps.filter(Boolean))].slice(0, 80);
  if (!stamps.length) return out;
  const { data, error } = await sb
    .from("activities")
    .select("id,type,source_id,occurred_at,summary,content,raw_payload,metadata")
    .eq("type", "calendar_event")
    .in("occurred_at", stamps);
  if (error) {
    console.error("timeline.lifecycle.calendar_time", error.message);
    return out;
  }
  for (const row of data || []) {
    const rec = row as ActRow;
    const key = timeKey(rec.occurred_at);
    if (!key) continue;
    const list = out.get(key) || [];
    list.push(rec);
    out.set(key, list);
  }
  return out;
}

function pickCalByTime(
  byTime: Map<string, ActRow[]>,
  occurredAt: string | null,
  title: string,
): ActRow | undefined {
  if (!occurredAt) return undefined;
  const list = byTime.get(timeKey(occurredAt) || occurredAt) || [];
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  const needle = title.toLowerCase().slice(0, 24);
  return (
    list.find((c) =>
      (c.summary || "").toLowerCase().includes(needle.slice(0, 12)),
    ) || list[0]
  );
}

async function fetchCalendarEvents(
  sb: SupabaseClient,
  eventIds: string[],
): Promise<Map<string, ActRow>> {
  const out = new Map<string, ActRow>();
  const ids = [...new Set(eventIds.map((s) => s.trim()).filter(Boolean))].slice(
    0,
    80,
  );
  if (!ids.length) return out;
  const { data, error } = await sb
    .from("activities")
    .select("id,type,source_id,occurred_at,summary,content,raw_payload,metadata")
    .eq("type", "calendar_event")
    .in("source_id", ids);
  if (error) {
    console.error("timeline.lifecycle.calendar", error.message);
    return out;
  }
  for (const row of data || []) {
    const rec = row as ActRow;
    const payload = asRecord(rec.raw_payload);
    const keys = [str(rec.source_id), str(payload.event_id)].filter(
      Boolean,
    ) as string[];
    for (const k of keys) out.set(k, rec);
  }
  return out;
}

async function fetchCheckins(
  sb: SupabaseClient,
  activityIds: string[],
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  if (!activityIds.length) return out;
  try {
    const { data, error } = await sb
      .from("graph_checkin_runs")
      .select("activity_id,status,summary,created_at")
      .in("activity_id", activityIds.slice(0, 200))
      .eq("status", "applied")
      .order("created_at", { ascending: false });
    if (error) {
      console.error("timeline.lifecycle.checkin", error.message);
      return out;
    }
    for (const row of data || []) {
      const id = str((row as { activity_id?: unknown }).activity_id);
      if (!id || out.has(id)) continue;
      out.set(id, (row as { summary?: unknown }).summary);
    }
  } catch (e) {
    console.error("timeline.lifecycle.checkin", e);
  }
  return out;
}

async function fetchApprovals(
  sb: SupabaseClient,
  activityIds: string[],
): Promise<Map<string, RelatedWorkApproval[]>> {
  const out = new Map<string, RelatedWorkApproval[]>();
  if (!activityIds.length) return out;
  try {
    const { data, error } = await sb
      .from("approvals")
      .select("id,title,item_type,status,activity_id,decided_at,created_at")
      .in("activity_id", activityIds.slice(0, 200))
      .order("created_at", { ascending: false })
      .limit(80);
    if (error) {
      console.error("timeline.lifecycle.approvals", error.message);
      return out;
    }
    for (const row of data || []) {
      const aid = str((row as { activity_id?: unknown }).activity_id);
      const id = str((row as { id?: unknown }).id);
      if (!aid || !id) continue;
      const list = out.get(aid) || [];
      list.push({
        id,
        title: str((row as { title?: unknown }).title) || "approval",
        item_type: str((row as { item_type?: unknown }).item_type) || "approval",
        status: str((row as { status?: unknown }).status) || "pending",
      });
      out.set(aid, list);
    }
  } catch (e) {
    console.error("timeline.lifecycle.approvals", e);
  }
  return out;
}

function mergeApprovals(
  ...lists: Array<RelatedWorkApproval[] | undefined>
): RelatedWorkApproval[] {
  const seen = new Set<string>();
  const out: RelatedWorkApproval[] = [];
  for (const list of lists) {
    for (const a of list || []) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      out.push(a);
    }
  }
  out.sort((a, b) => {
    const pa = a.status === "pending" ? 0 : 1;
    const pb = b.status === "pending" ? 0 : 1;
    return pa - pb;
  });
  return out.slice(0, 12);
}

function mergeRelated(
  ...lists: Array<LifecycleRelated[] | null | undefined>
): LifecycleRelated[] {
  const seen = new Set<string>();
  const out: LifecycleRelated[] = [];
  for (const list of lists) {
    for (const r of list || []) {
      const key = `${r.type || ""}:${r.id || r.label || r.name || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function pickCal(
  cals: Map<string, ActRow>,
  item: LifecycleSourceItem | undefined,
  extraIds: Array<string | null | undefined>,
): ActRow | undefined {
  const ids: string[] = [];
  for (const extra of extraIds) if (extra) ids.push(extra);
  if (item) {
    const bag = new Set<string>();
    collectEventIds(item, bag);
    ids.push(...bag);
  }
  for (const id of ids) {
    const hit = cals.get(id);
    if (hit) return hit;
  }
  return undefined;
}

function buildOne(args: {
  title: string;
  occurredAt: string | null;
  briefItem?: LifecycleSourceItem;
  meetingItem?: LifecycleSourceItem;
  briefWiki: string | null;
  meetingWiki: string | null;
  briefAct?: ActRow;
  meetingAct?: ActRow;
  cal?: ActRow;
  checkin?: unknown;
  extraApprovals: RelatedWorkApproval[];
}): MeetingLifecycle {
  const {
    title,
    occurredAt,
    briefItem,
    meetingItem,
    briefWiki,
    meetingWiki,
    briefAct,
    meetingAct,
    cal,
    checkin,
    extraApprovals,
  } = args;
  const split = splitNotesAndTranscript(
    meetingAct?.content || meetingItem?.content_preview || null,
  );
  const notesDoc = docFromActivity(meetingAct, meetingItem, meetingWiki);
  const notes: MeetingDoc | null = notesDoc
    ? { ...notesDoc, body: split.notes || notesDoc.body }
    : split.notes
      ? { title, summary: extractExecutiveSummary(split.notes), body: split.notes, wiki_path: meetingWiki }
      : null;
  return {
    invite: inviteFromCalendar(
      cal,
      title,
      occurredAt || meetingItem?.occurred_at || briefItem?.occurred_at || null,
      meetingItem?.metadata || briefItem?.metadata,
    ),
    brief: docFromActivity(briefAct, briefItem, briefWiki),
    notes,
    transcript: split.transcript,
    related: mergeRelated(meetingItem?.related, briefItem?.related),
    db_updates: dbUpdatesFromCheckin(checkin),
    tasks: [
      ...(meetingItem?.work?.tasks || []),
      ...(briefItem?.work?.tasks || []),
    ].filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i),
    approvals: mergeApprovals(
      extraApprovals,
      meetingItem?.work?.approvals,
      briefItem?.work?.approvals,
    ),
  };
}

/**
 * Batch-load invite / notes / check-in / decided approvals for timeline cards.
 * Best-effort — never throws.
 */
export async function attachMeetingLifecycles(
  sb: SupabaseClient,
  items: LifecycleSourceItem[],
  fused: LifecycleFusedIn[] | null,
): Promise<{
  byItemId: Map<string, MeetingLifecycle>;
  fusedLives: MeetingLifecycle[];
}> {
  const byItemId = new Map<string, MeetingLifecycle>();
  const fusedLives: MeetingLifecycle[] = [];
  const itemById = new Map(items.map((i) => [String(i.id), i]));
  const activityIds = new Set<string>();
  const eventIds = new Set<string>();
  const meetingIds: string[] = [];

  for (const it of items) {
    activityIds.add(it.id);
    collectEventIds(it, eventIds);
    if (it.type === "meeting_note") meetingIds.push(it.id);
  }
  for (const f of fused || []) {
    if (f.brief?.activity_id) activityIds.add(f.brief.activity_id);
    if (f.meeting?.activity_id) {
      activityIds.add(f.meeting.activity_id);
      meetingIds.push(f.meeting.activity_id);
    }
    if (f.gap_event_id) eventIds.add(f.gap_event_id);
  }

  const times = [
    ...items.map((i) => i.occurred_at || ""),
    ...(fused || []).map((f) => f.occurred_at || ""),
  ].filter(Boolean);
  const [acts, cals, calsByTime, checkins, approvals] = await Promise.all([
    fetchActivities(sb, [...activityIds]),
    fetchCalendarEvents(sb, [...eventIds]),
    fetchCalendarByTime(sb, times),
    fetchCheckins(sb, [...new Set(meetingIds)]),
    fetchApprovals(sb, [...activityIds]),
  ]);

  for (const it of items) {
    const isBrief = it.type === "wiki_meeting_brief";
    const isMeeting = it.type === "meeting_note";
    const wiki =
      str(it.metadata?.wiki_source_path) ||
      str(asRecord(it.metadata?.wiki_sync).source_path) ||
      str(it.metadata?.path);
    const life = buildOne({
      title: it.summary || "Untitled",
      occurredAt: it.occurred_at || null,
      briefItem: isBrief ? it : undefined,
      meetingItem: isMeeting ? it : undefined,
      briefWiki: isBrief ? wiki : null,
      meetingWiki: isMeeting ? wiki : null,
      briefAct: isBrief ? acts.get(it.id) : undefined,
      meetingAct: isMeeting ? acts.get(it.id) : undefined,
      cal:
        pickCal(cals, it, []) ||
        pickCalByTime(calsByTime, it.occurred_at || null, it.summary || ""),
      checkin: checkins.get(it.id),
      extraApprovals: approvals.get(it.id) || [],
    });
    byItemId.set(it.id, life);
  }

  for (const f of fused || []) {
    const briefItem = f.brief?.activity_id
      ? itemById.get(String(f.brief.activity_id))
      : undefined;
    const meetingItem = f.meeting?.activity_id
      ? itemById.get(String(f.meeting.activity_id))
      : undefined;
    const extra: RelatedWorkApproval[] = [];
    if (f.brief?.activity_id) extra.push(...(approvals.get(f.brief.activity_id) || []));
    if (f.meeting?.activity_id) {
      extra.push(...(approvals.get(f.meeting.activity_id) || []));
    }
    fusedLives.push(
      buildOne({
        title: f.title,
        occurredAt: f.occurred_at,
        briefItem,
        meetingItem,
        briefWiki: f.brief?.wiki_path || null,
        meetingWiki: f.meeting?.wiki_path || null,
        briefAct: f.brief?.activity_id
          ? acts.get(String(f.brief.activity_id))
          : undefined,
        meetingAct: f.meeting?.activity_id
          ? acts.get(String(f.meeting.activity_id))
          : undefined,
        cal:
          pickCal(cals, meetingItem || briefItem, [f.gap_event_id]) ||
          pickCalByTime(calsByTime, f.occurred_at, f.title),
        checkin: f.meeting?.activity_id
          ? checkins.get(String(f.meeting.activity_id))
          : undefined,
        extraApprovals: extra,
      }),
    );
  }

  return { byItemId, fusedLives };
}
