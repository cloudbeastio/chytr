/**
 * Concept A task drawer timeline (T#######). Pure: no React, no `@/` imports,
 * so node tests can import it directly.
 *
 * Merges the task's sources into one newest-first list:
 *   - Work      — task_history_page items (status_change … guard_event), plus
 *                 task files and work-item sessions the history does not
 *                 already carry.
 *   - Email / Calendar — activities linked by `mentions` (entity_type=task).
 *   - Messages  — ops.work_item_messages for this task.
 *   - Goose chats — the viewer's own Goose threads on this task, plus one
 *     entry for Main-thread questions asked on it (T#######).
 *   - Source    — what the task was created from (T#######), resolved
 *     server-side by `task_source_get`. Always the very last (oldest) entry.
 *     Generic: icon / label / bucket come from TASK_SOURCE_REGISTRY keyed by
 *     `source_type`; nothing here knows about meetings.
 * Comments stay a Work kind (`comment`); they are not Goose chats and not
 * work-item messages.
 */

export type TimelineCategory = "email" | "calendar" | "messages" | "goose" | "work" | "other";

export const TIMELINE_FILTERS = [
  { id: "all", label: "All activity" },
  { id: "email", label: "Email" },
  { id: "calendar", label: "Calendar" },
  { id: "messages", label: "Messages" },
  { id: "goose", label: "Goose chats" },
  { id: "work", label: "Work" },
] as const;
export type TimelineFilter = (typeof TIMELINE_FILTERS)[number]["id"];

export type TimelineIcon =
  | "chat"
  | "file"
  | "send"
  | "mail"
  | "calendar"
  | "qa"
  | "check"
  | "session"
  | "back"
  | "branch"
  | "person"
  | "edit"
  | "plus"
  | "comment"
  | "approval"
  | "shield"
  | "activity"
  | "meeting";

export type TimelineEntry = {
  id: string;
  at: string;
  category: TimelineCategory;
  icon: TimelineIcon;
  title: string;
  actor: string;
  detail?: string;
  /** Open targets — each one renders as a deep link on the row. */
  threadId?: string;
  messageId?: string;
  activityId?: string;
  activityType?: string;
  session?: { url: string; label: string };
  workItemLabel?: string;
  fileId?: string;
  fileUrl?: string;
  fileName?: string;
  prUrl?: string;
  approvalId?: string;
  /** The record this row is about (dedupe key between sources). */
  recordRef?: { table: string; id: string };
  /** A generic "open this record" deep link (the task's source entry). */
  openRecord?: { table: string; id: string; label: string };
  /** True for the "Created from …" entry. */
  isSource?: boolean;
};

// ---- task source (T#######) ----

/**
 * What a task was created from — the one shape `task_source_get` returns for
 * every source type. `occurred_at` may be null; it is never invented.
 */
export type TaskSource = {
  source_type: string;
  record_type: string;
  record_id: string;
  display_name: string;
  occurred_at: string | null;
  open: { table: string; id: string };
};

export type TaskSourceStyle = {
  icon: TimelineIcon;
  /** Row actor, e.g. "Meeting". */
  label: string;
  /** Link text, e.g. "Open meeting". */
  openLabel: string;
  category: TimelineCategory;
};

/**
 * The ONE place a source type gets its icon and words. Adding a source later
 * = one resolver case in `_task_source_resolve` + one entry here. A
 * source_type with no entry renders nothing (the feed looks as it does today).
 */
export const TASK_SOURCE_REGISTRY: Readonly<Record<string, TaskSourceStyle>> = {
  meeting: { icon: "meeting", label: "Meeting", openLabel: "Open meeting", category: "calendar" },
};

/** Validate the RPC payload; anything off-shape is "no known source". */
export function parseTaskSource(v: unknown): TaskSource | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const open = o.open as Record<string, unknown> | null | undefined;
  if (
    typeof o.source_type !== "string" ||
    typeof o.record_type !== "string" ||
    typeof o.record_id !== "string" ||
    !o.record_id ||
    !open ||
    typeof open.table !== "string" ||
    typeof open.id !== "string"
  ) {
    return null;
  }
  const at = typeof o.occurred_at === "string" && !Number.isNaN(Date.parse(o.occurred_at)) ? o.occurred_at : null;
  return {
    source_type: o.source_type,
    record_type: o.record_type,
    record_id: o.record_id,
    display_name: typeof o.display_name === "string" && o.display_name.trim() ? o.display_name : o.source_type,
    occurred_at: at,
    open: { table: open.table, id: open.id },
  };
}

/** The "Created from …" entry, or null when the source type is not registered. */
export function sourceEntry(
  source: TaskSource | null | undefined,
  registry: Readonly<Record<string, TaskSourceStyle>> = TASK_SOURCE_REGISTRY,
): TimelineEntry | null {
  if (!source) return null;
  const style = registry[source.source_type];
  if (!style) return null;
  return {
    id: `src:${source.record_type}:${source.record_id}`,
    at: source.occurred_at ?? "",
    category: style.category,
    icon: style.icon,
    title: `Created from ${source.display_name}`,
    actor: style.label,
    recordRef: { table: source.record_type, id: source.record_id },
    openRecord: { table: source.open.table, id: source.open.id, label: style.openLabel },
    isSource: true,
  };
}

// ---- input shapes (structural subsets of the API payloads) ----

export type TlHistoryItem = {
  id: string;
  at: string;
  kind: string;
  actor?: { label?: string } | null;
  summary: string;
  ref?: Record<string, unknown> | null;
};

export type TlActivity = {
  id: string;
  type: string;
  occurred_at: string | null;
  summary: string | null;
  source?: string | null;
};

export type TlMessage = {
  id: string;
  body: string;
  created_at: string;
  state: string;
  urgency?: string;
  from_name?: string | null;
  from_label?: string | null;
  work_item_id: string | null;
  work_item_short_id: string | null;
};

export type TlThread = {
  id: string;
  title: string | null;
  status: string;
  created_at: string;
  last_activity_at: string;
  /** T#######: the viewer's Main-thread messages tagged to this task. */
  main?: boolean;
};

export type TlFile = {
  file_id: string;
  file_name: string;
  linked_at: string;
  link_kind?: string;
};

export type TlWorkItem = {
  id: string;
  short_id?: string | null;
  kind: string;
  role?: string | null;
  status: string;
  session_url: string | null;
  session_kind: string | null;
  claimed_by_name?: string | null;
  claimed_at: string | null;
  created_at: string | null;
  open?: boolean;
};

export type TlEvidence = { kind: string; id: string; link_type?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

export function roleLabel(role: string | null | undefined, kind?: string): string {
  const r = role || "";
  if (r === "build") return "Build";
  if (r === "qa") return "QA";
  if (r === "review") return "Review";
  if (r === "final_review") return "Final review";
  if (r === "escalation") return "Escalation";
  if (r === "message") return "Message";
  return r || kind || "Work";
}

export function sessionKindLabel(kind: string | null | undefined): string {
  switch ((kind || "").toLowerCase()) {
    case "cursor":
      return "Cursor";
    case "claude":
      return "Claude";
    case "routine":
      return "Routine";
    case "drone":
      return "Drone";
    case "human":
      return "Human";
    default:
      return kind || "Session";
  }
}

/** Activity type → filter bucket. */
export function activityCategory(type: string | null | undefined): TimelineCategory {
  const t = (type || "").toLowerCase();
  if (t === "gmail_thread" || t === "email" || t.includes("email") || t.includes("gmail")) {
    return "email";
  }
  if (t === "calendar_event" || t.includes("calendar")) return "calendar";
  return "other";
}

function historyIcon(item: TlHistoryItem): TimelineIcon {
  const s = item.summary.toLowerCase();
  switch (item.kind) {
    case "status_change":
      if (/\b(qa)\b/.test(s)) return "qa";
      if (/\b(done)\b/.test(s)) return "check";
      if (/\b(todo|backlog)\b/.test(s)) return "back";
      return "session";
    case "reassignment":
      return "person";
    case "field_change":
      return "edit";
    case "checkin":
      return /fail|reject|bounce|blocked/.test(s) ? "back" : "check";
    case "work_item":
      return /qa|verify/.test(s) ? "qa" : "session";
    case "comment":
      return "comment";
    case "approval":
      return "approval";
    case "pr":
      return "branch";
    case "scope_revision":
      return "edit";
    case "guard_event":
      return "shield";
    default:
      return "activity";
  }
}

/** ops.work_items.kind → a readable word ("task-qa" → "QA"). */
export function workKindLabel(kind: string): string {
  switch (kind) {
    case "task":
    case "task-fix":
    case "build":
      return "Build";
    case "task-qa":
    case "task-verify":
      return "QA";
    case "task-review":
      return "Review";
    case "cos-escalation":
      return "Escalation";
    case "task-message":
      return "Message";
    default:
      return kind;
  }
}

const HISTORY_KIND_LABEL: Record<string, string> = {
  status_change: "Status",
  reassignment: "Reassigned",
  field_change: "Field",
  checkin: "Check-in",
  work_item: "Work item",
  comment: "Comment",
  approval: "Approval",
  pr: "Pull request",
  scope_revision: "Scope",
  guard_event: "Guard",
};

export function historyKindLabel(kind: string): string {
  return HISTORY_KIND_LABEL[kind] ?? kind;
}

function historyTitle(item: TlHistoryItem): string {
  const s = item.summary || historyKindLabel(item.kind);
  if (item.kind === "status_change") {
    const m = s.match(/^status:\s*"?([a-z_]+)"?$/i);
    if (m) return `Moved to ${m[1]}`;
  }
  if (item.kind === "reassignment") {
    const m = s.match(/^assignee_id:\s*"?(.+?)"?$/);
    if (m) return `Reassigned to ${m[1]}`;
  }
  if (item.kind === "field_change") {
    const m = s.match(/^([a-z_]+):/);
    if (m) return `Changed ${m[1].replace(/_/g, " ")}`;
  }
  if (item.kind === "work_item") {
    const m = s.match(/^(\S+)\s+(\S+)$/);
    if (m) return `${workKindLabel(m[1])} ${m[2]}`;
  }
  if (item.kind === "pr") {
    const m = s.match(/\/pull\/(\d+)/);
    if (m) return `Linked pull request #${m[1]}`;
  }
  if (item.kind === "comment" || item.kind === "checkin" || item.kind === "scope_revision") {
    const first = s.split(/\n/)[0];
    return first.length > 90 ? `${first.slice(0, 88)}…` : first;
  }
  return s.length > 90 ? `${s.slice(0, 88)}…` : s;
}

function historyDetail(item: TlHistoryItem): string | undefined {
  const ref = item.ref ?? {};
  if (item.kind === "comment" || item.kind === "checkin" || item.kind === "scope_revision") {
    return item.summary && item.summary.length > 0 ? item.summary : undefined;
  }
  return str(ref.note) ?? str(ref.reason) ?? str(ref.findings) ?? str(ref.detail as unknown);
}

export type BuildTimelineInput = {
  history: TlHistoryItem[];
  activities: TlActivity[];
  messages: TlMessage[];
  threads: TlThread[];
  files: TlFile[];
  workItems: TlWorkItem[];
  evidence?: TlEvidence[];
  /** T#######: what the task was created from (null/absent = unknown). */
  source?: TaskSource | null;
  /** Override for tests; defaults to TASK_SOURCE_REGISTRY. */
  sourceRegistry?: Readonly<Record<string, TaskSourceStyle>>;
};

export function workItemLabel(w: TlWorkItem): string {
  return w.short_id || `${w.id.slice(0, 8)}…`;
}

/** Merge every source into one newest-first list. */
export function buildTimeline(input: BuildTimelineInput): TimelineEntry[] {
  const wiById = new Map(input.workItems.map((w) => [w.id, w]));
  const out: TimelineEntry[] = [];
  const wiInHistory = new Set<string>();
  const filesSeen = new Set<string>();

  for (const h of input.history) {
    const ref = h.ref ?? {};
    const e: TimelineEntry = {
      id: `h:${h.id}`,
      at: h.at,
      category: "work",
      icon: historyIcon(h),
      title: historyTitle(h),
      actor: [h.actor?.label, historyKindLabel(h.kind)].filter(Boolean).join(" · "),
      detail: historyDetail(h),
    };
    const wid = str(ref.work_item_id);
    if (wid) {
      wiInHistory.add(wid);
      const w = wiById.get(wid);
      if (w) {
        e.workItemLabel = workItemLabel(w);
        if (w.session_url) {
          e.session = { url: w.session_url, label: `${roleLabel(w.role, w.kind)} session` };
        }
      }
    }
    if (h.kind === "pr") {
      const link = str(ref.link_id) ?? h.summary;
      if (/^https?:\/\//.test(link)) e.prUrl = link;
    }
    if (h.kind === "approval" && isUuid(ref.approval_id)) e.approvalId = ref.approval_id;
    out.push(e);
  }

  for (const a of input.activities) {
    const cat = activityCategory(a.type);
    out.push({
      id: `a:${a.id}`,
      at: a.occurred_at ?? "",
      category: cat,
      icon: cat === "email" ? "mail" : cat === "calendar" ? "calendar" : "activity",
      title: a.summary || a.type,
      actor: cat === "email" ? "Email" : cat === "calendar" ? "Calendar" : a.type,
      activityId: a.id,
      activityType: a.type,
      recordRef: { table: "activities", id: a.id },
    });
  }

  for (const m of input.messages) {
    const w = m.work_item_id ? wiById.get(m.work_item_id) : undefined;
    const to = w?.claimed_by_name || (w ? roleLabel(w.role, w.kind) : "the task");
    const from = m.from_name ?? m.from_label ?? "You";
    out.push({
      id: `m:${m.id}`,
      at: m.created_at,
      category: "messages",
      icon: "send",
      title: `${from === "the operator" ? "You" : from} messaged ${to}`,
      actor: ["Message", w ? roleLabel(w.role, w.kind) : null].filter(Boolean).join(" · "),
      detail: m.body,
      messageId: m.id,
      workItemLabel: m.work_item_short_id ?? (w ? workItemLabel(w) : undefined),
      session: w?.session_url
        ? { url: w.session_url, label: `${roleLabel(w.role, w.kind)} session` }
        : undefined,
    });
  }

  for (const t of input.threads) {
    out.push({
      id: `g:${t.id}`,
      at: t.last_activity_at || t.created_at,
      category: "goose",
      icon: "chat",
      title: t.title || "Goose chat",
      actor: t.main ? "Goose chat · asked on this task" : `Goose chat · ${threadStatusLabel(t.status)}`,
      threadId: t.id,
    });
  }

  for (const f of input.files) {
    // The same file linked twice (T#######) is one row.
    if (filesSeen.has(f.file_id)) continue;
    filesSeen.add(f.file_id);
    out.push({
      id: `f:${f.file_id}`,
      at: f.linked_at,
      category: "work",
      icon: "file",
      title: `Attached ${f.file_name}`,
      actor: "File",
      fileId: f.file_id,
      fileName: f.file_name,
    });
  }

  // Work items the history page did not mention get their own session row.
  for (const w of input.workItems) {
    if (wiInHistory.has(w.id)) continue;
    const at = w.claimed_at ?? w.created_at;
    if (!at) continue;
    out.push({
      id: `w:${w.id}`,
      at,
      category: "work",
      icon: w.role === "qa" ? "qa" : "session",
      title: `${roleLabel(w.role, w.kind)} ${w.open ? "started" : w.status}`,
      actor: [w.claimed_by_name, sessionKindLabel(w.session_kind)].filter(Boolean).join(" · "),
      workItemLabel: workItemLabel(w),
      session: w.session_url
        ? { url: w.session_url, label: `${roleLabel(w.role, w.kind)} session` }
        : undefined,
    });
  }

  // T#######: the source is the task's first event, so it sits at the very
  // bottom whatever its date (missing, or later than the task's creation).
  // The same record reached another way (e.g. a `mentions` activity) is shown
  // once, as the source.
  const src = sourceEntry(input.source, input.sourceRegistry);
  if (!src) return sortNewestFirst(out);
  const key = (r: { table: string; id: string }) => `${r.table}:${r.id}`;
  const srcKey = key(src.recordRef!);
  const rest = out.filter((e) => !e.recordRef || key(e.recordRef) !== srcKey);
  return [...sortNewestFirst(rest), src];
}

export function sortNewestFirst<T extends { at: string; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ta = Date.parse(a.at) || 0;
    const tb = Date.parse(b.at) || 0;
    if (tb !== ta) return tb - ta;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

export function filterTimeline(rows: TimelineEntry[], filter: TimelineFilter): TimelineEntry[] {
  if (filter === "all") return rows;
  return rows.filter((r) => r.category === filter);
}

export function threadStatusLabel(status: string): string {
  switch (status) {
    case "in_progress":
      return "Working";
    case "needs_input":
      return "Needs input";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "main":
      return "Main chat";
    default:
      return status || "—";
  }
}

// ---- Pacific day grouping ----

const PT = "America/Los_Angeles";

/** "2026-12-23" in Pacific time — the day-group key. */
export function ptDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  return parts;
}

/** "Wed, Dec 23" in Pacific time. */
export function ptDayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Undated";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PT,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
}

/** "2:45 PM" in Pacific time. */
export function ptTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: PT,
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

/** "Dec 23 · 2:45 PM" in Pacific time. */
export function ptStamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: PT,
    month: "short",
    day: "numeric",
  }).format(d);
  return `${day} · ${ptTime(iso)}`;
}

export type TimelineDay = {
  /** Unique per group (a day can appear twice when the source sits at the bottom). */
  key: string;
  /** The Pacific day ("2026-12-23") or "unknown". */
  day: string;
  label: string;
  entries: TimelineEntry[];
};

/**
 * Consecutive rows on the same Pacific day form one group. Rows are not
 * re-sorted, so a pinned row (the source) can open a second group for a day
 * already shown above, or an "Undated" group; keys stay unique.
 */
export function groupByPtDay(rows: TimelineEntry[]): TimelineDay[] {
  const days: TimelineDay[] = [];
  const seen = new Map<string, number>();
  for (const r of rows) {
    const day = ptDayKey(r.at);
    const last = days[days.length - 1];
    if (last && last.day === day) {
      last.entries.push(r);
      continue;
    }
    const n = seen.get(day) ?? 0;
    seen.set(day, n + 1);
    days.push({ key: n === 0 ? day : `${day}#${n}`, day, label: ptDayLabel(r.at), entries: [r] });
  }
  return days;
}

// ---- Up next (remaining gates) ----

export const UP_NEXT_ORDER = ["qa", "review", "final_review", "human_close"] as const;
export type UpNextGate = (typeof UP_NEXT_ORDER)[number];

/** Mid-sentence gate words: "After QA", "After review". */
const GATE_WORD: Record<UpNextGate, string> = {
  qa: "QA",
  review: "review",
  final_review: "final review",
  human_close: "close approval",
};

export type UpNextRow = { gate: UpNextGate; title: string; when: string };

/**
 * Remaining gates from `expected_steps` (`_task_exec_expected_steps`), in the
 * fixed order qa → review → final_review → human_close. Gates, not calendar
 * items: `when` says what each one waits on.
 */
export function upNextRows(
  expectedSteps: readonly string[],
  names: Partial<Record<UpNextGate, string | null>> = {},
): UpNextRow[] {
  const pending = UP_NEXT_ORDER.filter((g) => expectedSteps.includes(g));
  return pending.map((gate, i) => {
    const who = names[gate];
    let title: string;
    switch (gate) {
      case "qa":
        title = who ? `${who} verifies the result` : "QA verifies the result";
        break;
      case "review":
        title = who ? `${who} reviews the result` : "Reviewer checks the result";
        break;
      case "final_review":
        title = who ? `${who} gives final review` : "Final review";
        break;
      default:
        title = who ? `${who} approves closure` : "You approve closure";
    }
    const prev = i > 0 ? pending[i - 1] : null;
    const when = prev ? `After ${GATE_WORD[prev]}` : "After delivery";
    return { gate, title, when };
  });
}

/** Evidence links of type file / design_doc not already in the attachment list. */
export function evidenceFiles(
  evidence: readonly TlEvidence[] | undefined,
  attachedIds: ReadonlySet<string>,
): Array<{ id: string; linkType: string; isUrl: boolean }> {
  if (!evidence) return [];
  const out: Array<{ id: string; linkType: string; isUrl: boolean }> = [];
  const seen = new Set<string>();
  for (const e of evidence) {
    if (e.kind !== "file" || !e.id || seen.has(e.id) || attachedIds.has(e.id)) continue;
    seen.add(e.id);
    out.push({ id: e.id, linkType: e.link_type || "file", isUrl: /^https?:\/\//.test(e.id) });
  }
  return out;
}
