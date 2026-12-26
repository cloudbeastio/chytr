"use client";

import Link from "next/link";

export type DeskKnowledgePayload = {
  found?: boolean;
  pinned?: Array<{ body?: string; created_at?: string; pinned?: boolean }>;
  decisions?: Array<{
    approval_id?: string;
    title?: string;
    item_type?: string;
  }>;
  scratchpad?: { text?: string; updated_at?: string } | null;
  notes?: Array<{ id?: string; body?: string; occurred_at?: string }>;
  unavailable?: string[];
};

type Props = {
  data: DeskKnowledgePayload | null;
  loading: boolean;
  error: string | null;
};

export function DeskKnowledgeSection({ data, loading, error }: Props) {
  if (loading && !data) {
    return <p className="task-desc">Loading knowledge…</p>;
  }
  if (error) return <div className="error">{error}</div>;
  if (data?.unavailable?.includes("desk_page_read")) {
    return (
      <p className="muted task-desc">Knowledge section unavailable (read missing).</p>
    );
  }

  const pinned = data?.pinned ?? [];
  const decisions = data?.decisions ?? [];
  const notes = data?.notes ?? [];
  const scratch =
    data?.scratchpad &&
    typeof data.scratchpad === "object" &&
    typeof data.scratchpad.text === "string"
      ? data.scratchpad.text
      : "";

  return (
    <section className="desk-page-section">
      <h2 className="project-work-section-title">Pinned guidance</h2>
      {pinned.length ? (
        <ul className="drawer-activity">
          {pinned.map((row, i) => (
            <li key={i}>
              {row.body?.slice(0, 200) ?? "—"}
              {row.created_at ? ` · ${row.created_at}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="task-desc related-list-empty">No pinned memory.</p>
      )}

      <h2 className="project-work-section-title">Decisions</h2>
      {decisions.length ? (
        <ul className="drawer-activity">
          {decisions.map((d) => (
            <li key={d.approval_id}>
              {d.approval_id ? (
                <Link href={`/approvals?open=approvals:${d.approval_id}`}>
                  {d.title ?? d.item_type ?? "Decision"}
                </Link>
              ) : (
                d.title ?? "Decision"
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="task-desc related-list-empty">No pending decisions.</p>
      )}

      <h2 className="project-work-section-title">Scratchpad</h2>
      {scratch.trim() ? (
        <pre className="desk-scratch-read">{scratch.slice(0, 1200)}</pre>
      ) : (
        <p className="task-desc related-list-empty">Scratchpad empty.</p>
      )}

      <h2 className="project-work-section-title">Recent notes</h2>
      {notes.length ? (
        <ul className="drawer-activity">
          {notes.map((n) => (
            <li key={n.id}>{n.body ?? "—"}</li>
          ))}
        </ul>
      ) : (
        <p className="task-desc related-list-empty">No recent notes.</p>
      )}
    </section>
  );
}