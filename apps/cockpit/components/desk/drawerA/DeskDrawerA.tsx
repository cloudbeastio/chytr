"use client";

import "@/app/desk-drawer-a.css";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { ProjectOwnerReassign } from "@/components/ProjectPanels";
import { deskPageHref } from "@/lib/desk/deskViews";
import { parseMainChatId } from "@/lib/goose/mainChat";
import { requestTaskChat } from "@/lib/task/pendingChat";
import type { DeskDrawerPanelKind } from "@/lib/desk/panelChoice";
import {
  DESK_TABS,
  liveSession,
  type DeskDrawerPayload,
  type DeskTab,
} from "@/lib/desk/drawerA";
import { DdIcon } from "./icons";
import {
  ActivityTab,
  AgentToolsTab,
  BacklogTab,
  ChatsTab,
  FilesTab,
  InProgressTab,
  KnowledgeTab,
  SessionsTab,
  type DeskDrawerActions,
} from "./DeskDrawerTabs";

const KIND_LABEL: Record<DeskDrawerPanelKind, string> = {
  role: "Role desk",
  client: "Client desk",
  shared: "Team desk",
};

/**
 * Desk drawer Concept A (T#######). One body for role, client and team/shared
 * desks: the tab set is identical, `kind` only changes header copy. Mounted
 * by EntityDrawer for projects when task-first is on; with the flag off the
 * legacy drawer stays.
 */
export function DeskDrawerA({
  projectId,
  kind,
  onEdit,
  onSaved,
}: {
  projectId: string;
  kind: DeskDrawerPanelKind;
  onEdit: () => void;
  onSaved: () => void;
}) {
  const drawer = useEntityDrawerOptional();
  const goose = useGooseOptional();
  const gooseOn = Boolean(goose?.enabled);
  const [data, setData] = useState<DeskDrawerPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<DeskTab>("Activity");
  const [details, setDetails] = useState(false);
  /** T#######: the desk's own "Main chat" entry open in the Chats tab. */
  const [chatId, setChatId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<DeskDrawerPayload>(
        `/cockpit/api/projects/${encodeURIComponent(projectId)}/drawer`,
      );
      setData(res);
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

  // T#######: a question sent from the Goose bar on this desk lands on the
  // viewer's Main thread; re-read when a Goose turn finishes so the desk's
  // "Main chat" entry appears or updates without reopening the drawer.
  const chatStatus = gooseOn && goose ? goose.chatStatus : "ready";
  const prevChatStatus = useRef(chatStatus);
  useEffect(() => {
    const was = prevChatStatus.current;
    prevChatStatus.current = chatStatus;
    const busy = (st: string) => st === "submitted" || st === "streaming";
    if (!busy(was) || busy(chatStatus)) return;
    const t = setTimeout(() => void load(), 600);
    return () => clearTimeout(t);
  }, [chatStatus, load]);

  const goTab = useCallback((t: DeskTab) => {
    setDetails(false);
    setTab(t);
    if (t !== "Chats") setChatId(null);
  }, []);

  const actions: DeskDrawerActions = {
    openTask: (id) => drawer?.openEntity("tasks", id),
    openSession: ({ url, workItemId }) => {
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      else drawer?.openEntity("work_items", workItemId);
    },
    openFile: async (fileId) => {
      setActionError(null);
      try {
        const res = await apiGet<{ url: string }>(`/cockpit/api/files/${fileId}/url`);
        window.open(res.url, "_blank", "noopener,noreferrer");
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      }
    },
    openThread: (id) => {
      // T#######: a Main-chat entry is a record's tagged Main-thread messages,
      // never a goose_threads id — never hand it to goose.openThread.
      const main = parseMainChatId(id);
      if (main?.table === "tasks") {
        requestTaskChat(main.id, id);
        drawer?.openEntity("tasks", main.id);
        return;
      }
      if (main) {
        setDetails(false);
        setTab("Chats");
        setChatId(id);
        return;
      }
      if (gooseOn) goose?.openThread(id);
    },
    openRoutine: (name) => drawer?.openEntity("ops_jobs", name),
    openApproval: (id) => drawer?.openEntity("approvals", id),
    goTab,
  };

  if (error && !data) return <div className="error">{error}</div>;
  if (!data) return <p className="task-desc">Loading desk…</p>;

  const p = data.project;
  const live = liveSession(data.sessions);
  const name = p.name || "Desk";
  const metaBits = [
    KIND_LABEL[kind],
    p.parent?.name ? `Reports to ${p.parent.name}` : null,
    p.default_runtime_name ? `Default agent ${p.default_runtime_name}` : null,
  ].filter(Boolean);
  const liveLine = live
    ? `${live.runtime_name || "An agent"} is on ${live.task_title?.trim() || live.task_short_id || live.kind || "work"}`
    : "No live session";
  const uploadDomain = (p.domain || "shared").toLowerCase();

  let body: React.ReactNode;
  if (details) {
    const counts = data.tasks.reduce<Record<string, number>>((acc, t) => {
      const s = (t.status || "unknown").toLowerCase();
      acc[s] = (acc[s] ?? 0) + 1;
      return acc;
    }, {});
    body = (
      <div className="dda-pane">
        <div className="dda-apart dda-return">
          <button type="button" className="dda-link" onClick={() => setDetails(false)}>
            <DdIcon name="back" /> Back to {tab.toLowerCase()}
          </button>
          <span className="dda-label">Details</span>
        </div>
        <h2>{name}</h2>
        {p.summary ? <p>{p.summary}</p> : null}
        <dl className="dda-props">
          <div>
            <dt>Type</dt>
            <dd>{KIND_LABEL[kind]}</dd>
          </div>
          {p.parent ? (
            <div>
              <dt>Parent</dt>
              <dd>
                <EntityRef table="projects" id={p.parent.id} label={p.parent.name || undefined} noGlyph />
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Status</dt>
            <dd>{p.status || "—"}</dd>
          </div>
          <div>
            <dt>Domain</dt>
            <dd>{p.domain || "—"}</dd>
          </div>
          <div>
            <dt>Owner</dt>
            <dd>
              {p.owner_user_id ? <EntityRef table="users" id={p.owner_user_id} /> : "Unowned"}
              <ProjectOwnerReassign
                projectId={p.id}
                currentOwnerId={p.owner_user_id}
                onDone={() => {
                  void load();
                  onSaved();
                }}
              />
            </dd>
          </div>
          <div>
            <dt>Default agent</dt>
            <dd>
              {p.default_runtime_name || "—"}
              {p.dispatch_mode ? ` · ${p.dispatch_mode}` : ""}
            </dd>
          </div>
          <div>
            <dt>Tasks</dt>
            <dd>
              {Object.entries(counts)
                .map(([s, n]) => `${s} ${n}`)
                .join(" · ") || "none"}
            </dd>
          </div>
          <div>
            <dt>Routines</dt>
            <dd>{data.routines.length}</dd>
          </div>
        </dl>
        <div className="dda-line dda-actions" style={{ marginTop: 14 }}>
          <button type="button" className="dda-btn" onClick={onEdit}>
            <DdIcon name="edit" size={14} /> Edit desk
          </button>
          <Link href={deskPageHref(p.id)} className="dda-btn" style={{ color: "inherit", borderRadius: 7, textDecoration: "none" }}>
            Open desk page
          </Link>
        </div>
        {data.unavailable.length ? (
          <p className="dda-hint">Not loaded: {data.unavailable.join(", ")}.</p>
        ) : null}
      </div>
    );
  } else if (tab === "Activity") {
    body = <ActivityTab data={data} actions={actions} />;
  } else if (tab === "In progress") {
    body = <InProgressTab data={data} actions={actions} />;
  } else if (tab === "Backlog") {
    body = <BacklogTab data={data} actions={actions} />;
  } else if (tab === "Chats") {
    body = (
      <ChatsTab
        data={data}
        actions={actions}
        gooseOn={gooseOn}
        chatId={chatId}
        onSelectChat={setChatId}
        onContinue={
          gooseOn && drawer ? () => drawer.openEntity("projects", projectId, { goose: "chat" }) : undefined
        }
      />
    );
  } else if (tab === "Sessions") {
    body = <SessionsTab data={data} actions={actions} />;
  } else if (tab === "Files") {
    body = <FilesTab data={data} actions={actions} domain={uploadDomain} onUploaded={() => void load()} />;
  } else if (tab === "Knowledge") {
    body = <KnowledgeTab data={data} actions={actions} />;
  } else {
    body = <AgentToolsTab data={data} actions={actions} onSaved={onSaved} />;
  }

  return (
    <div className="dda" data-desk-drawer="a" data-desk-kind={kind}>
      <header className="dda-head">
        <div className="dda-apart dda-meta">
          <div className="dda-line dda-crumb">
            <DdIcon name="grid" size={14} />
            <Link href="/desks" style={{ color: "inherit" }}>
              Desks
            </Link>
            <DdIcon name="right" size={11} />
            <span>{name}</span>
          </div>
          <button
            type="button"
            className="dda-link"
            aria-pressed={details}
            onClick={() => setDetails((v) => !v)}
          >
            <DdIcon name="info" size={14} /> Details
          </button>
        </div>
        <h1>{name}</h1>
        <div className="dda-apart dda-status">
          <span className="dda-line">
            <span className={`dda-dot${live ? "" : " idle"}`} />
            {liveLine}
          </span>
          {live ? (
            <button
              type="button"
              className="dda-link"
              onClick={() => actions.openSession({ url: live.session_url, workItemId: live.id })}
            >
              Live session <DdIcon name="arrow" size={14} />
            </button>
          ) : null}
        </div>
        <p className="dda-meta" style={{ marginBottom: 6 }}>
          {metaBits.join(" · ")}
        </p>
        <div className="dda-line dda-actions">
          <button type="button" className="dda-link" onClick={() => goTab("Chats")}>
            <DdIcon name="chat" size={14} /> Chat with Goose
          </button>
          <button type="button" className="dda-link" onClick={onEdit}>
            <DdIcon name="edit" size={14} /> Edit desk
          </button>
          <Link href={deskPageHref(p.id)} className="dda-link" style={{ textDecoration: "none" }}>
            Open desk page <DdIcon name="arrow" size={13} />
          </Link>
        </div>
      </header>
      <nav className="dda-nav" aria-label="Desk drawer sections">
        {DESK_TABS.map((t) => (
          <button key={t} type="button" aria-pressed={!details && t === tab} onClick={() => goTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      {actionError ? <p className="dda-error">{actionError}</p> : null}
      {body}
    </div>
  );
}
