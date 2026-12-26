"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { ProjectPanelDeskTools } from "@/components/desk/clientProjectSections";
import type { ProjectDetail } from "@/lib/projects";
import {
  backlogGroups,
  buildDeskTimeline,
  fileSize,
  inProgressGroups,
  ptDayLabel,
  ptStamp,
  ptTime,
  type DeskDrawerPayload,
  type DeskDrawerSession,
  type DeskDrawerTask,
  type DeskEvent,
  type DeskHandoffRow,
  type DeskTab,
} from "@/lib/desk/drawerA";
import { DdIcon, type DdIconName } from "./icons";

export type DeskDrawerActions = {
  openTask: (id: string) => void;
  openSession: (s: { url: string | null; workItemId: string }) => void;
  openFile: (fileId: string) => void;
  openThread: (id: string) => void;
  openRoutine: (name: string) => void;
  openApproval: (id: string) => void;
  goTab: (tab: DeskTab) => void;
};

function titleCase(s: string): string {
  return s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function taskTitle(t: Pick<DeskDrawerTask, "title" | "short_id" | "id">): string {
  return t.title?.trim() || t.short_id || `Task ${t.id.slice(0, 8)}`;
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

const EVENT_ICON: Record<DeskEvent["icon"], DdIconName> = {
  work: "work",
  check: "check",
  x: "x",
  session: "session",
  file: "file",
  chat: "chat",
  pin: "pin",
};

function openLabel(e: DeskEvent): string {
  switch (e.target.kind) {
    case "task":
      return "Open task";
    case "session":
      return e.target.url ? "Open session" : "Open work item";
    case "file":
      return "View file";
    case "thread":
      return "Open chat";
    default:
      return `Open ${e.target.tab.toLowerCase()}`;
  }
}

export function ActivityTab({
  data,
  actions,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const events = buildDeskTimeline(data);
  if (!events.length) {
    return (
      <div className="dda-pane">
        <p>No activity on this desk yet.</p>
      </div>
    );
  }
  const go = (e: DeskEvent) => {
    const t = e.target;
    if (t.kind === "task") actions.openTask(t.id);
    else if (t.kind === "session") actions.openSession({ url: t.url, workItemId: t.workItemId });
    else if (t.kind === "file") actions.openFile(t.fileId);
    else if (t.kind === "thread") actions.openThread(t.id);
    else actions.goTab(t.tab);
  };
  return (
    <div className="dda-timeline">
      {events.map((e, j) => {
        const day = ptDayLabel(e.at);
        const prevDay = j > 0 ? ptDayLabel(events[j - 1].at) : null;
        const nextDay = j < events.length - 1 ? ptDayLabel(events[j + 1].at) : null;
        const isOpen = open.has(e.key);
        return (
          <div key={e.key}>
            {day !== prevDay ? (
              <div className="dda-day">
                {day} · PT<span className="dda-rule" />
              </div>
            ) : null}
            <div className={`dda-event${nextDay !== day ? " last" : ""}`}>
              <span className={`dda-node${j === 0 ? " active" : ""}`}>
                <DdIcon name={EVENT_ICON[e.icon]} />
              </span>
              <div>
                <button
                  type="button"
                  className="dda-headline"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpen((prev) => {
                      const next = new Set(prev);
                      if (next.has(e.key)) next.delete(e.key);
                      else next.add(e.key);
                      return next;
                    })
                  }
                >
                  <span>{e.title}</span>
                  <time dateTime={e.at}>{ptTime(e.at)}</time>
                  <DdIcon name={isOpen ? "down" : "right"} size={14} />
                </button>
                <div className="dda-evmeta">{e.meta}</div>
                {isOpen ? (
                  <div className="dda-note">
                    {e.detail ? <div>{e.detail}</div> : null}
                    <button type="button" className="dda-link" onClick={() => go(e)}>
                      {openLabel(e)} <DdIcon name="arrow" size={13} />
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Task rows (In progress / Backlog)                                   */
/* ------------------------------------------------------------------ */

function sessionForTask(
  sessions: DeskDrawerSession[],
  t: DeskDrawerTask,
): DeskDrawerSession | null {
  return (
    sessions.find((s) => s.id === t.work_item_id) ??
    sessions.find((s) => s.task_id === t.id) ??
    null
  );
}

function TaskRow({
  task,
  session,
  actions,
  live,
}: {
  task: DeskDrawerTask;
  session: DeskDrawerSession | null;
  actions: DeskDrawerActions;
  live?: boolean;
}) {
  const s = (task.status || "").toLowerCase();
  const stamp =
    s === "done" ? task.completed_at || task.updated_at : s === "backlog" ? task.created_at : task.updated_at;
  const bits = [
    task.short_id,
    titleCase(s || "task"),
    session?.runtime_name,
    session?.short_id,
    ptStamp(stamp),
  ].filter(Boolean);
  const isLive = live && session && ["claimed", "running"].includes((session.status || "").toLowerCase());
  return (
    <button type="button" className="dda-resource" onClick={() => actions.openTask(task.id)}>
      <span className={`dda-node${isLive ? " active" : ""}`}>
        <DdIcon name={isLive ? "session" : "work"} />
      </span>
      <span>
        <b>{taskTitle(task)}</b>
        <small>{bits.join(" · ")}</small>
      </span>
      {live ? (
        <span className="dda-link">
          Open <DdIcon name="arrow" size={13} />
        </span>
      ) : (
        <DdIcon name="right" size={14} />
      )}
    </button>
  );
}

function Fold({
  label,
  count,
  defaultOpen = false,
  children,
}: {
  label: string;
  count: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="dda-group">
      <button type="button" className="dda-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="dda-label">
          {label} · {count}
        </span>
        <DdIcon name={open ? "down" : "right"} size={14} />
      </button>
      {open ? children : null}
    </div>
  );
}

/** Long folded lists render in pages so a 500-task Done group stays light. */
function Paged({
  tasks,
  render,
  page = 25,
}: {
  tasks: DeskDrawerTask[];
  render: (t: DeskDrawerTask) => React.ReactNode;
  page?: number;
}) {
  const [n, setN] = useState(page);
  return (
    <>
      {tasks.slice(0, n).map(render)}
      {tasks.length > n ? (
        <button type="button" className="dda-link" style={{ marginTop: 8 }} onClick={() => setN((v) => v + page)}>
          Show {Math.min(page, tasks.length - n)} more of {tasks.length - n}
        </button>
      ) : null}
    </>
  );
}

function HandoffList({
  title,
  rows,
  data,
  actions,
}: {
  title: string;
  rows: DeskHandoffRow[];
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  if (!rows.length) return null;
  return (
    <div className="dda-group">
      <div className="dda-label">
        {title} · {rows.length}
      </div>
      {rows.map((row, i) => {
        const tid = typeof row.task_id === "string" ? row.task_id : "";
        const t = data.tasks.find((x) => x.id === tid);
        const other =
          row.other_desk === "restricted"
            ? "restricted desk"
            : row.other_desk && typeof row.other_desk === "object"
              ? row.other_desk.name || "another desk"
              : "another desk";
        const bits = [
          t?.short_id,
          other,
          typeof row.age === "number" ? `${row.age}d` : null,
          row.next_actor?.label ? `next: ${row.next_actor.label}` : null,
          row.impact,
        ].filter(Boolean);
        return (
          <button
            key={`${tid}-${i}`}
            type="button"
            className="dda-resource"
            disabled={!tid}
            onClick={() => tid && actions.openTask(tid)}
          >
            <span className="dda-node">
              <DdIcon name="person" />
            </span>
            <span>
              <b>{t ? taskTitle(t) : tid ? `Task ${tid.slice(0, 8)}` : "Handoff"}</b>
              <small>{bits.join(" · ")}</small>
            </span>
            <DdIcon name="right" size={14} />
          </button>
        );
      })}
    </div>
  );
}

export function InProgressTab({
  data,
  actions,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  const groups = inProgressGroups(data.tasks);
  const live = groups.filter((g) => !g.collapsed);
  const { waiting_on_others, owed_to_others } = data.work;
  return (
    <div className="dda-pane">
      {live.map((g) => (
        <div className="dda-group" key={g.key}>
          <div className="dda-label">
            {g.label} · {g.tasks.length}
          </div>
          {g.tasks.map((t) => (
            <TaskRow key={t.id} task={t} session={sessionForTask(data.sessions, t)} actions={actions} live />
          ))}
        </div>
      ))}
      <HandoffList title="Waiting on others" rows={waiting_on_others} data={data} actions={actions} />
      <HandoffList title="Owed to others" rows={owed_to_others} data={data} actions={actions} />
      {groups
        .filter((g) => g.collapsed)
        .map((g) => (
          <Fold key={g.key} label={g.label} count={g.tasks.length}>
            <Paged
              tasks={g.tasks}
              render={(t) => (
                <TaskRow key={t.id} task={t} session={null} actions={actions} />
              )}
            />
          </Fold>
        ))}
      {!live.length && !waiting_on_others.length && !owed_to_others.length ? (
        <p className="dda-hint">Nothing live on this desk. Done stays at the bottom.</p>
      ) : null}
    </div>
  );
}

export function BacklogTab({
  data,
  actions,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  const { backlog, cancelled } = backlogGroups(data.tasks);
  return (
    <div className="dda-pane">
      <div className="dda-apart">
        <h2>Backlog</h2>
        <span className="dda-meta">{backlog.length} parked</span>
      </div>
      {backlog.length ? (
        <Paged
          tasks={backlog}
          page={40}
          render={(t) => <TaskRow key={t.id} task={t} session={null} actions={actions} />}
        />
      ) : (
        <p className="dda-hint">No parked tasks.</p>
      )}
      {cancelled.length ? (
        <Fold label="Cancelled" count={cancelled.length}>
          <Paged
            tasks={cancelled}
            render={(t) => <TaskRow key={t.id} task={t} session={null} actions={actions} />}
          />
        </Fold>
      ) : null}
      <p className="dda-hint">
        Backlog stays off In progress until a start is approved. Promote from the task drawer or
        Approvals.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chats / Sessions / Files                                            */
/* ------------------------------------------------------------------ */

export function ChatsTab({
  data,
  actions,
  gooseOn,
  chatId = null,
  onSelectChat,
  onContinue,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
  gooseOn: boolean;
  /** T#######: the desk's "Main chat" entry being read; null = the list. */
  chatId?: string | null;
  onSelectChat?: (id: string | null) => void;
  /** Opens the Goose bar on this desk; absent when Goose is off. */
  onContinue?: () => void;
}) {
  const open = chatId ? data.threads.find((t) => t.id === chatId && t.main && !t.task_id) : null;
  if (chatId) {
    const turns = open?.messages ?? [];
    return (
      <div className="dda-pane" data-testid="dda-chat-main">
        <div className="dda-apart dda-return">
          <button type="button" className="dda-link" onClick={() => onSelectChat?.(null)}>
            <DdIcon name="back" /> All chats
          </button>
        </div>
        <h2>Main chat on this desk</h2>
        <div className="dda-meta">
          Goose · {turns.length} message{turns.length === 1 ? "" : "s"} asked on this desk
        </div>
        {turns.length === 0 ? <p className="dda-hint">No Goose messages on this desk yet.</p> : null}
        {turns.map((m) => (
          <div className="dda-note" key={m.id}>
            <div className="dda-apart">
              <b>{m.role === "user" ? "You" : "Goose"}</b>
              <time dateTime={m.created_at}>
                {ptStamp(m.created_at)} {ptTime(m.created_at)}
              </time>
            </div>
            <div className="dda-turn-body">{m.content}</div>
          </div>
        ))}
        <div className="dda-apart">
          <span className="dda-meta">Private · only you see this chat</span>
          {onContinue ? (
            <button type="button" className="dda-link" onClick={onContinue}>
              <DdIcon name="chat" size={14} /> Continue
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className="dda-pane">
      <div className="dda-apart">
        <h2>Goose chats</h2>
        <span className="dda-meta dda-line">
          <DdIcon name="lock" size={13} />
          Only you
        </span>
      </div>
      {data.threads.length ? (
        data.threads.map((t) => (
          <button
            key={t.id}
            type="button"
            className="dda-resource"
            // Main-chat entries open without Goose: the desk's in this tab,
            // a task's in its drawer. Spun-off threads open in Goose.
            disabled={!gooseOn && !t.main}
            onClick={() => actions.openThread(t.id)}
          >
            <span className="dda-node">
              <DdIcon name="chat" />
            </span>
            <span>
              <b>Goose · {t.title?.trim() || "untitled chat"}</b>
              <small>
                {[
                  ptStamp(t.last_activity_at),
                  t.task_short_id || "Desk",
                  t.main ? "Asked on the record" : t.status && t.status !== "idle" ? titleCase(t.status) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            <DdIcon name="right" size={14} />
          </button>
        ))
      ) : (
        <p className="dda-hint">
          No Goose chats on this desk or its tasks yet. Ask Goose from the bar below with this
          desk open and the chat lands here.
        </p>
      )}
      {!gooseOn ? <p className="dda-hint">Goose is off for this view.</p> : null}
    </div>
  );
}

export function SessionsTab({
  data,
  actions,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  if (!data.sessions.length) {
    return (
      <div className="dda-pane">
        <h2>Work sessions</h2>
        <p className="dda-hint">No work items on this desk yet.</p>
      </div>
    );
  }
  return (
    <div className="dda-pane">
      <h2>Work sessions</h2>
      {data.sessions.map((s) => {
        const live = ["claimed", "running"].includes((s.status || "").toLowerCase());
        const bits = [
          s.short_id,
          s.task_short_id,
          s.kind,
          s.status ? titleCase(s.status) : null,
          ptStamp(s.claimed_at || s.created_at),
        ].filter(Boolean);
        return (
          <button
            key={s.id}
            type="button"
            className="dda-resource"
            onClick={() => actions.openSession({ url: s.session_url, workItemId: s.id })}
          >
            <span className={`dda-node${live ? " active" : ""}`}>
              <DdIcon name="session" />
            </span>
            <span>
              <b>{s.runtime_name || (s.session_kind ? titleCase(s.session_kind) : "Agent")}</b>
              <small>{bits.join(" · ")}</small>
            </span>
            <span className="dda-link">
              {s.session_url ? (live ? "Live" : "Open") : "Details"} <DdIcon name="arrow" size={13} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function FilesTab({
  data,
  actions,
  domain,
  onUploaded,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
  domain: string;
  onUploaded: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      // Existing attach path: reserve → PUT → commit → file_link, server-side.
      const form = new FormData();
      form.append("file", file);
      form.append("entity_type", "project");
      form.append("entity_id", data.project.id);
      form.append("domain", domain);
      form.append("link_kind", "attached-to");
      const res = await fetch("/cockpit/api/files", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || json.ok === false) throw new Error(json.error || `upload failed (${res.status})`);
      onUploaded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="dda-pane">
      <div className="dda-apart">
        <h2>Desk files</h2>
        <button type="button" className="dda-link" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? "Uploading…" : "Attach file"}
        </button>
        <input ref={inputRef} type="file" hidden onChange={(e) => void onPick(e.target.files)} />
      </div>
      {error ? <p className="dda-error">{error}</p> : null}
      {data.files.length ? (
        data.files.map((f) => (
          <button key={f.link_id} type="button" className="dda-resource" onClick={() => actions.openFile(f.file_id)}>
            <DdIcon name="file" size={19} />
            <span>
              <b>{f.file_name}</b>
              <small>
                {[fileSize(f.size_bytes), ptStamp(f.linked_at), f.task_short_id || "Desk"].join(" · ")}
              </small>
            </span>
            <span className="dda-link">
              View <DdIcon name="arrow" size={13} />
            </span>
          </button>
        ))
      ) : (
        <p className="dda-hint">No files on this desk or its tasks.</p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Knowledge                                                           */
/* ------------------------------------------------------------------ */

export function KnowledgeTab({
  data,
  actions,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
}) {
  const k = data.knowledge;
  const pinned = k.pinned ?? [];
  const notes = k.notes ?? [];
  const decisions = k.decisions ?? [];
  const scratch = typeof k.scratchpad?.text === "string" ? k.scratchpad.text : "";
  const empty = !pinned.length && !notes.length && !decisions.length && !scratch.trim();
  return (
    <div className="dda-pane">
      <div className="dda-apart">
        <h2>Knowledge</h2>
        <span className="dda-meta dda-line">
          <DdIcon name="lock" size={13} />
          Desk owner
        </span>
      </div>
      {pinned.map((m, i) => (
        <div className="dda-resource" key={`p-${i}`}>
          <span className="dda-node">
            <DdIcon name="pin" />
          </span>
          <span>
            <b>Pinned</b>
            <small>{m.body}</small>
          </span>
        </div>
      ))}
      {decisions.length ? (
        <div className="dda-group">
          <div className="dda-label">Pending decisions · {decisions.length}</div>
          {decisions.map((d, i) => (
            <button
              key={d.approval_id ?? i}
              type="button"
              className="dda-resource"
              disabled={!d.approval_id}
              onClick={() => d.approval_id && actions.openApproval(d.approval_id)}
            >
              <span className="dda-node">
                <DdIcon name="check" />
              </span>
              <span>
                <b>{d.title || titleCase(d.item_type || "decision")}</b>
                <small>{d.item_type ? titleCase(d.item_type) : "Approval"}</small>
              </span>
              <DdIcon name="right" size={14} />
            </button>
          ))}
        </div>
      ) : null}
      {notes.length ? (
        <div className="dda-group">
          <div className="dda-label">Notes · {notes.length}</div>
          {notes.map((n, i) => (
            <div className="dda-resource" key={n.id ?? i}>
              <span className="dda-node">
                <DdIcon name="file" />
              </span>
              <span>
                <b>Note</b>
                <small>
                  {n.occurred_at ? `${ptStamp(n.occurred_at)} · ` : ""}
                  {n.body}
                </small>
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {scratch.trim() ? (
        <div className="dda-group">
          <div className="dda-label">
            Scratchpad{k.scratchpad?.updated_at ? ` · ${ptStamp(k.scratchpad.updated_at)}` : ""}
          </div>
          <pre className="dda-scratch">{scratch}</pre>
        </div>
      ) : null}
      {empty ? <p className="dda-hint">No pinned memory, notes, decisions or scratchpad yet.</p> : null}
      <p className="dda-hint">Edit scratch and memory from Agent tools.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Agent tools                                                         */
/* ------------------------------------------------------------------ */

export function AgentToolsTab({
  data,
  actions,
  onSaved,
}: {
  data: DeskDrawerPayload;
  actions: DeskDrawerActions;
  onSaved: () => void;
}) {
  const projectId = data.project.id;
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setDetail(await apiGet<ProjectDetail>(`/cockpit/api/projects/${projectId}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [projectId]);
  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);
  useOnDrawerRefresh(() => load());
  const routinesHidden = data.unavailable.includes("ops_routines_list");

  return (
    <div className="dda-pane">
      <div className="dda-group">
        <div className="dda-label">Routines · {data.routines.length}</div>
        {data.routines.length ? (
          data.routines.map((r) => (
            <button key={r.name} type="button" className="dda-resource" onClick={() => actions.openRoutine(r.name)}>
              <span className="dda-node">
                <DdIcon name="clock" />
              </span>
              <span>
                <b>{r.name}</b>
                <small>
                  {[
                    r.enabled ? "On" : "Off",
                    r.trigger_mode,
                    r.schedule_cron,
                    r.runtime_name,
                    r.last_run_at ? `last ${ptStamp(r.last_run_at)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <DdIcon name="right" size={14} />
            </button>
          ))
        ) : (
          <p className="dda-hint">
            {routinesHidden ? "Routines are visible to workspace admins only." : "No routines point at this desk."}
          </p>
        )}
      </div>
      <div className="dda-group dda-tools">
        <div className="dda-label">Desk tools</div>
        {error ? <p className="dda-error">{error}</p> : null}
        {detail ? (
          <ProjectPanelDeskTools
            projectId={projectId}
            detail={detail}
            onSaved={onSaved}
            reload={() => void load()}
          />
        ) : !error ? (
          <p className="dda-hint">Loading desk tools…</p>
        ) : null}
      </div>
    </div>
  );
}
