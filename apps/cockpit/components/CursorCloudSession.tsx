"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet, apiSend } from "@/lib/api/client";
import type { CursorCloudSessionRow } from "@/lib/cursorCloudApi";
import {
  applyStreamPayload,
  cloneStreamParts,
  type StreamPart,
} from "@/lib/cursorCloudStream";
import { shortIdLabel } from "@/lib/shortId";

type SessionPayload = {
  ok: true;
  session: CursorCloudSessionRow;
  task?: {
    id: string;
    short_id: string | null;
    title: string | null;
    status: string | null;
    project_id: string | null;
  } | null;
  work_item?: {
    id: string;
    short_id: string | null;
    status: string | null;
    session_kind: string | null;
    session_url: string | null;
    project_id: string | null;
  } | null;
  project?: { id: string; name: string | null } | null;
};

/**
 * In-app Cursor Cloud chat canvas (design §7).
 * Navigate-away = silent keep-alive (no cancel). Reload remounts from DB bc_id.
 */
export function CursorCloudSession({
  runtimeId,
  sessionId,
}: {
  runtimeId: string;
  sessionId: string;
}) {
  const drawer = useEntityDrawerOptional();
  const [session, setSession] = useState<CursorCloudSessionRow | null>(null);
  const [task, setTask] = useState<SessionPayload["task"]>(null);
  const [workItem, setWorkItem] = useState<SessionPayload["work_item"]>(null);
  const [project, setProject] = useState<SessionPayload["project"]>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [parts, setParts] = useState<StreamPart[]>([]);
  const [streamExpired, setStreamExpired] = useState(false);
  const [showWake, setShowWake] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const partsRef = useRef<StreamPart[]>([]);
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<SessionPayload>(
        `/cockpit/api/cursor-cloud/sessions/${sessionId}`,
      );
      setSession(data.session);
      setTask(data.task ?? null);
      setWorkItem(data.work_item ?? null);
      setProject(data.project ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll session metadata while creating/running.
  useEffect(() => {
    if (!session) return;
    if (session.state !== "creating" && session.state !== "running") return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [session, load]);

  // Attach SSE when we have a run id.
  useEffect(() => {
    if (!session?.last_run_id || streamExpired) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    partsRef.current = [];
    setParts([]);

    void (async () => {
      try {
        const res = await fetch(
          `/cockpit/api/cursor-cloud/sessions/${sessionId}/stream`,
          { signal: ac.signal, credentials: "same-origin" },
        );
        if (res.status === 410) {
          setStreamExpired(true);
          setNotice("Stream expired — showing run snapshot (Get A Run fallback).");
          const body = await res.json().catch(() => null);
          if (body?.run) {
            const snap = body.run as {
              messages?: unknown;
              text?: string;
              status?: string;
            };
            const textOut =
              typeof snap.text === "string"
                ? snap.text
                : typeof snap.status === "string"
                  ? `Run status: ${snap.status}`
                  : null;
            if (textOut) {
              partsRef.current = [{ kind: "assistant", text: textOut }];
              setParts(cloneStreamParts(partsRef.current));
            } else {
              partsRef.current = [
                {
                  kind: "system",
                  text: `Run snapshot: ${JSON.stringify(body.run).slice(0, 600)}`,
                },
              ];
              setParts(cloneStreamParts(partsRef.current));
            }
          }
          return;
        }
        if (!res.ok || !res.body) {
          setNotice(`Stream HTTP ${res.status}`);
          return;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            applyStreamPayload(partsRef.current, payload);
            setParts(cloneStreamParts(partsRef.current));
          }
        }
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
        setNotice(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => ac.abort();
  }, [session?.last_run_id, sessionId, streamExpired]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [parts]);

  const busy =
    session?.state === "creating" ||
    session?.state === "running" ||
    sending;

  async function sendFollowUp() {
    const t = text.trim();
    if (!t || busy) return;
    setSending(true);
    setNotice(null);
    try {
      await apiSend(
        `/cockpit/api/cursor-cloud/sessions/${sessionId}/messages`,
        "POST",
        { text: t },
      );
      setText("");
      setStreamExpired(false);
      partsRef.current = [
        ...partsRef.current,
        { kind: "user", text: t },
      ];
      setParts(cloneStreamParts(partsRef.current));
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/409|agent_busy/i.test(msg)) {
        setNotice("Agent busy — wait until the current run finishes.");
      } else {
        setNotice(msg);
      }
    } finally {
      setSending(false);
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!session) return <div className="empty">Loading session…</div>;

  const events = Array.isArray(session.tool_events)
    ? (session.tool_events as { summary?: string; kind?: string; at?: string }[])
    : [];

  const taskLabel =
    shortIdLabel(task?.short_id) ||
    (task?.id ? `${task.id.slice(0, 8)}…` : null);
  const wiLabel =
    shortIdLabel(workItem?.short_id) ||
    (workItem?.id ? `${workItem.id.slice(0, 8)}…` : null);

  return (
    <div className="cursor-cloud-session">
      <div className="panel-head">
        <div>
          <p className="muted small">
            <Link href={`/agents/${runtimeId}`}>← Agents</Link>
            {taskLabel ? (
              <>
                {" · "}
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => drawer?.openEntity("tasks", task!.id)}
                >
                  {taskLabel}
                </button>
              </>
            ) : null}
          </p>
          <h1>Cloud session</h1>
          <p className="muted">
            {session.state}
            {session.run_status ? ` · run ${session.run_status}` : ""}
            {session.bc_id ? ` · ${session.bc_id}` : ""}
          </p>
          {task?.title ? (
            <p className="muted small">{task.title}</p>
          ) : null}
        </div>
        <a
          className="btn"
          href={session.agent_url}
          target="_blank"
          rel="noreferrer"
        >
          Cursor ↗
        </a>
      </div>

      {notice ? <div className="notice">{notice}</div> : null}

      <div className="cursor-cloud-layout">
        <main className="cursor-cloud-main">
          <div className="cursor-cloud-transcript card" ref={transcriptRef}>
            {session.prompt_preview ? (
              <div className="cursor-cloud-wake">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowWake((v) => !v)}
                >
                  {showWake ? "Hide wake preview" : "Show wake preview"}
                </button>
                {showWake ? (
                  <pre className="cursor-cloud-pre muted">
                    {session.prompt_preview}
                  </pre>
                ) : null}
              </div>
            ) : null}
            {events.map((ev, i) => (
              <div key={`${ev.at ?? i}-${i}`} className="cursor-cloud-event">
                <span className="chip chip-off">{ev.kind ?? "event"}</span>
                <span>{ev.summary ?? ""}</span>
              </div>
            ))}
            {parts.map((p, i) => {
              if (p.kind === "assistant") {
                return (
                  <div key={i} className="cursor-cloud-bubble assistant">
                    <div className="cursor-cloud-bubble-label">Agent</div>
                    <pre className="cursor-cloud-prose">{p.text}</pre>
                  </div>
                );
              }
              if (p.kind === "user") {
                return (
                  <div key={i} className="cursor-cloud-bubble user">
                    <div className="cursor-cloud-bubble-label">You</div>
                    <pre className="cursor-cloud-prose">{p.text}</pre>
                  </div>
                );
              }
              if (p.kind === "tool") {
                return (
                  <div key={i} className="cursor-cloud-event">
                    <span className="chip chip-off">{p.name}</span>
                    <span className="muted small">{p.summary}</span>
                  </div>
                );
              }
              return (
                <div key={i} className="muted small cursor-cloud-status">
                  {p.text}
                </div>
              );
            })}
            {!events.length && !parts.length ? (
              <div className="empty">Waiting for agent activity…</div>
            ) : null}
          </div>

          <div className="cursor-cloud-composer card">
            <textarea
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={busy}
              placeholder={
                busy
                  ? "Composer disabled while run is creating/running…"
                  : "Follow-up message…"
              }
            />
            <button
              type="button"
              className="btn primary"
              disabled={busy || !text.trim()}
              onClick={() => void sendFollowUp()}
            >
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </main>

        <aside className="cursor-cloud-panel card">
          <h2>Context</h2>
          <p className="muted small">Task → work item → project</p>
          {task || workItem || project ? (
            <ul className="cursor-cloud-ladder">
              {task ? (
                <li>
                  Task{" "}
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => drawer?.openEntity("tasks", task.id)}
                  >
                    {taskLabel}
                  </button>
                  {task.status ? ` · ${task.status}` : ""}
                  {task.title ? (
                    <div className="muted small">{task.title}</div>
                  ) : null}
                </li>
              ) : null}
              {workItem ? (
                <li>
                  Work item{" "}
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => drawer?.openEntity("work_items", workItem.id)}
                  >
                    {wiLabel}
                  </button>
                  {workItem.status ? ` · ${workItem.status}` : ""}
                  {workItem.session_kind
                    ? ` · ${workItem.session_kind}`
                    : ""}
                </li>
              ) : null}
              {project ? (
                <li>
                  Project{" "}
                  <Link href={`/desks?view=list&open=${project.id}`}>
                    {project.name || project.id.slice(0, 8)}
                  </Link>
                </li>
              ) : null}
            </ul>
          ) : (
            <div className="empty">No work_item linked yet.</div>
          )}
          {session.error_message ? (
            <div className="error">{session.error_message}</div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
