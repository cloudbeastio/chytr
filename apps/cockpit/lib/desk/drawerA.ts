/**
 * Desk drawer Concept A (T#######) — payload types and pure helpers.
 *
 * The server route `GET /cockpit/api/projects/[id]/drawer` assembles one
 * payload; the client tabs group and merge it with the helpers below. Pure —
 * no React, no Supabase — so the grouping and timeline rules stay readable in
 * one place.
 */

import type { MainChatTurn } from "@/lib/goose/mainChat";

export type DeskDrawerTask = {
  id: string;
  short_id: string | null;
  title: string | null;
  status: string | null;
  task_type: string | null;
  created_at: string | null;
  updated_at: string | null;
  completed_at: string | null;
  work_item_id: string | null;
};

export type DeskDrawerSession = {
  id: string;
  short_id: string | null;
  kind: string | null;
  status: string | null;
  session_url: string | null;
  session_kind: string | null;
  runtime_name: string | null;
  task_id: string | null;
  task_short_id: string | null;
  task_title: string | null;
  created_at: string | null;
  updated_at: string | null;
  claimed_at: string | null;
};

export type DeskDrawerFile = {
  link_id: string;
  file_id: string;
  file_name: string;
  size_bytes: number;
  mime_type: string | null;
  linked_at: string;
  entity_type: "project" | "task";
  task_id: string | null;
  task_short_id: string | null;
};

export type DeskDrawerThread = {
  id: string;
  title: string | null;
  status: string;
  last_activity_at: string;
  created_at: string;
  /** Set when the thread is linked through one of the desk's tasks. */
  task_id: string | null;
  task_short_id: string | null;
  /**
   * T#######: a synthetic entry for the viewer's Main-thread messages tagged
   * to the desk (task_id null) or to one of its tasks. `id` is
   * `main:<table>:<record id>` (lib/goose/mainChat) — never a goose_threads id.
   */
  main?: boolean;
  /** The desk's own Main-thread turns, oldest first (desk entry only). */
  messages?: MainChatTurn[];
};

export type DeskDrawerRoutine = {
  name: string;
  enabled: boolean;
  trigger_mode: string | null;
  schedule_cron: string | null;
  runtime_name: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
};

export type DeskHandoffRow = {
  task_id?: string;
  other_desk?: { id?: string; name?: string } | "restricted" | null;
  age?: number;
  impact?: string;
  next_actor?: { label?: string } | null;
};

export type DeskKnowledge = {
  pinned?: Array<{ body?: string; created_at?: string; pinned?: boolean }>;
  decisions?: Array<{ approval_id?: string; title?: string; item_type?: string }>;
  scratchpad?: { text?: string; updated_at?: string } | null;
  notes?: Array<{ id?: string; body?: string; occurred_at?: string }>;
};

export type DeskDrawerPayload = {
  ok: true;
  project: {
    id: string;
    name: string | null;
    project_type: string | null;
    status: string | null;
    domain: string | null;
    summary: string | null;
    owner_user_id: string | null;
    parent: { id: string; name: string | null } | null;
    default_runtime_name: string | null;
    dispatch_mode: string | null;
  };
  tasks: DeskDrawerTask[];
  sessions: DeskDrawerSession[];
  files: DeskDrawerFile[];
  threads: DeskDrawerThread[];
  routines: DeskDrawerRoutine[];
  work: {
    waiting_on_others: DeskHandoffRow[];
    owed_to_others: DeskHandoffRow[];
  };
  knowledge: DeskKnowledge;
  /** Reads that failed or are not deployed; each one degrades on its own. */
  unavailable: string[];
};

export const LIVE_SESSION_STATUSES = new Set(["claimed", "running"]);

/** The current claimed/running work item with a session link, newest first. */
export function liveSession(
  sessions: DeskDrawerSession[],
): DeskDrawerSession | null {
  return (
    sessions.find(
      (s) => LIVE_SESSION_STATUSES.has((s.status || "").toLowerCase()) && s.session_url,
    ) ?? null
  );
}

/* ------------------------------------------------------------------ */
/* In progress / Backlog grouping                                      */
/* ------------------------------------------------------------------ */

export type TaskGroup = {
  key: string;
  label: string;
  tasks: DeskDrawerTask[];
  /** Done (In progress) and Cancelled (Backlog) start folded. */
  collapsed: boolean;
};

const PARKED = new Set(["backlog", "cancelled"]);

function ts(v: string | null | undefined): number {
  const n = v ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : 0;
}

function newestFirst(
  field: "updated_at" | "created_at" | "completed_at",
): (a: DeskDrawerTask, b: DeskDrawerTask) => number {
  return (a, b) =>
    ts(b[field] ?? b.updated_at) - ts(a[field] ?? a.updated_at);
}

function titleCase(s: string): string {
  return s
    .replace(/_/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * In progress (spec §In progress): todo, doing, qa, review (+ final_review),
 * then any other live status the enum grows, then done folded at the bottom.
 * Backlog and cancelled never appear here. Empty groups are omitted.
 */
export function inProgressGroups(tasks: DeskDrawerTask[]): TaskGroup[] {
  const by = new Map<string, DeskDrawerTask[]>();
  for (const t of tasks) {
    const s = (t.status || "").toLowerCase();
    if (!s || PARKED.has(s)) continue;
    const key = s === "final_review" ? "review" : s;
    const list = by.get(key) ?? [];
    list.push(t);
    by.set(key, list);
  }
  const fixed: Array<[string, string]> = [
    ["todo", "Todo"],
    ["doing", "Doing"],
    ["qa", "QA"],
    ["review", "Review"],
  ];
  const out: TaskGroup[] = [];
  for (const [key, label] of fixed) {
    const rows = by.get(key);
    if (rows?.length) {
      out.push({ key, label, tasks: rows.sort(newestFirst("updated_at")), collapsed: false });
    }
    by.delete(key);
  }
  const done = by.get("done") ?? [];
  by.delete("done");
  for (const [key, rows] of [...by.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out.push({ key, label: titleCase(key), tasks: rows.sort(newestFirst("updated_at")), collapsed: false });
  }
  if (done.length) {
    out.push({ key: "done", label: "Done", tasks: done.sort(newestFirst("completed_at")), collapsed: true });
  }
  return out;
}

/** Backlog newest first, then Cancelled folded at the bottom. */
export function backlogGroups(tasks: DeskDrawerTask[]): {
  backlog: DeskDrawerTask[];
  cancelled: DeskDrawerTask[];
} {
  const backlog = tasks
    .filter((t) => (t.status || "").toLowerCase() === "backlog")
    .sort(newestFirst("created_at"));
  const cancelled = tasks
    .filter((t) => (t.status || "").toLowerCase() === "cancelled")
    .sort(newestFirst("updated_at"));
  return { backlog, cancelled };
}

/* ------------------------------------------------------------------ */
/* Activity timeline                                                   */
/* ------------------------------------------------------------------ */

export type DeskEventIcon = "work" | "check" | "x" | "session" | "file" | "chat" | "pin";

export type DeskEventTarget =
  | { kind: "task"; id: string }
  | { kind: "session"; url: string | null; workItemId: string }
  | { kind: "file"; fileId: string }
  | { kind: "thread"; id: string }
  | { kind: "tab"; tab: DeskTab };

export type DeskEvent = {
  key: string;
  at: string;
  icon: DeskEventIcon;
  title: string;
  meta: string;
  detail: string | null;
  target: DeskEventTarget;
};

export const DESK_TABS = [
  "Activity",
  "In progress",
  "Backlog",
  "Chats",
  "Sessions",
  "Files",
  "Knowledge",
  "Agent tools",
] as const;
export type DeskTab = (typeof DESK_TABS)[number];

function taskLabel(t: { short_id: string | null; title: string | null; id: string }): string {
  return t.title?.trim() || t.short_id || `Task ${t.id.slice(0, 8)}`;
}

function snippet(s: string | null | undefined, n = 140): string | null {
  const t = (s || "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * Merge every desk source into one newest-first list (spec §Activity):
 * task work (created / done / cancelled / current status), work-item
 * sessions, files, the viewer's Goose threads, and knowledge pins/notes.
 * Capped so a 900-task desk renders a readable page, not a log dump.
 */
export function buildDeskTimeline(p: DeskDrawerPayload, cap = 80): DeskEvent[] {
  const ev: DeskEvent[] = [];
  for (const t of p.tasks) {
    const label = taskLabel(t);
    const sid = t.short_id || t.id.slice(0, 8);
    const s = (t.status || "").toLowerCase();
    if (s === "done" && (t.completed_at || t.updated_at)) {
      ev.push({
        key: `t-done-${t.id}`,
        at: (t.completed_at || t.updated_at) as string,
        icon: "check",
        title: `${label} closed`,
        meta: sid,
        detail: null,
        target: { kind: "task", id: t.id },
      });
    } else if (s === "cancelled" && t.updated_at) {
      ev.push({
        key: `t-cx-${t.id}`,
        at: t.updated_at,
        icon: "x",
        title: `${label} cancelled`,
        meta: sid,
        detail: null,
        target: { kind: "task", id: t.id },
      });
    } else if (s && s !== "backlog" && t.updated_at && t.updated_at !== t.created_at) {
      ev.push({
        key: `t-st-${t.id}`,
        at: t.updated_at,
        icon: "work",
        title: `${label} is ${titleCase(s).toLowerCase()}`,
        meta: sid,
        detail: null,
        target: { kind: "task", id: t.id },
      });
    }
    if (t.created_at) {
      ev.push({
        key: `t-new-${t.id}`,
        at: t.created_at,
        icon: "work",
        title: `${label} created`,
        meta: `${sid} · ${titleCase(s || "task")}`,
        detail: null,
        target: { kind: "task", id: t.id },
      });
    }
  }
  for (const w of p.sessions) {
    const at = w.claimed_at || w.created_at;
    if (!at) continue;
    const who = w.runtime_name || "An agent";
    const what = w.task_title?.trim() || w.task_short_id || w.kind || "work";
    ev.push({
      key: `w-${w.id}`,
      at,
      icon: "session",
      title: `${who} picked up ${what}`,
      meta: [w.task_short_id, w.short_id, w.status].filter(Boolean).join(" · "),
      detail: w.session_url ? "Open the session from here." : null,
      target: { kind: "session", url: w.session_url, workItemId: w.id },
    });
  }
  for (const f of p.files) {
    ev.push({
      key: `f-${f.link_id}`,
      at: f.linked_at,
      icon: "file",
      title: `Attached ${f.file_name}`,
      meta: f.task_short_id || "Desk",
      detail: null,
      target: { kind: "file", fileId: f.file_id },
    });
  }
  for (const th of p.threads) {
    ev.push({
      key: `g-${th.id}`,
      at: th.last_activity_at || th.created_at,
      icon: "chat",
      title: `Goose: ${th.title?.trim() || "untitled chat"}`,
      meta: th.task_short_id ? `Chat · ${th.task_short_id}` : "Chat · desk",
      detail: null,
      target: { kind: "thread", id: th.id },
    });
  }
  for (const [i, m] of (p.knowledge.pinned ?? []).entries()) {
    if (!m.created_at) continue;
    ev.push({
      key: `k-pin-${i}`,
      at: m.created_at,
      icon: "pin",
      title: "Desk memory pinned",
      meta: "Knowledge",
      detail: snippet(m.body),
      target: { kind: "tab", tab: "Knowledge" },
    });
  }
  for (const [i, n] of (p.knowledge.notes ?? []).entries()) {
    if (!n.occurred_at) continue;
    ev.push({
      key: `k-note-${n.id ?? i}`,
      at: n.occurred_at,
      icon: "pin",
      title: "Desk note",
      meta: "Knowledge",
      detail: snippet(n.body),
      target: { kind: "tab", tab: "Knowledge" },
    });
  }
  return ev
    .filter((e) => ts(e.at) > 0)
    .sort((a, b) => ts(b.at) - ts(a.at))
    .slice(0, cap);
}

/* ------------------------------------------------------------------ */
/* PT formatting                                                       */
/* ------------------------------------------------------------------ */

const PT = "America/Los_Angeles";

function ptDayKey(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: PT });
}

/** "Today" / "Yesterday" / "Dec 24" (PT), for timeline day headers. */
export function ptDayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const key = ptDayKey(d);
  if (key === ptDayKey(now)) return "Today";
  if (key === ptDayKey(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-US", { timeZone: PT, month: "short", day: "numeric" });
}

/** "3:36 PM" (PT). */
export function ptTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: PT,
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Today 3:36 PM" / "Dec 24" — compact row stamp. */
export function ptStamp(iso: string | null | undefined, now = new Date()): string {
  if (!iso || !ts(iso)) return "—";
  const day = ptDayLabel(iso, now);
  return day === "Today" || day === "Yesterday" ? `${day} ${ptTime(iso)}` : day;
}

export function fileSize(bytes: number): string {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

