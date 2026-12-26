"use client";

import { DomainChip } from "@/components/DomainChip";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DomainFilter } from "@/components/DomainFilter";
import { Modal } from "@/components/Modal";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { apiGet, apiSend } from "@/lib/api/client";
import type { Domain } from "@/lib/domain";
import { filterByDbDomain } from "@/lib/domain";
import type { Comment } from "@/lib/types";
import { actorStamp } from "@/lib/actorLabel";
import { useRuntimeNames } from "@/components/useRuntimeNames";

export function CommentsPanel() {
  const [domain, setDomain] = useState<"all" | Domain>("all");
  const [status, setStatus] = useState<"unread" | "all">("unread");
  const [rows, setRows] = useState<Comment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<Comment | null>(null);
  const runtimeNames = useRuntimeNames();

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (status !== "all") params.set("status", status);
      if (domain !== "all") params.set("domain", domain);
      params.set("limit", "100");
      const res = await apiGet<{ comments: Comment[] }>(
        `/cockpit/api/comments?${params}`,
      );
      setRows(res.comments || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [domain, status]);

  useEffect(() => {
    void load();
  }, [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("comments");
  const { active: relActive, filterRows: relFilterRows } = relFilter;

  // The related set is what was asked for, so the default "unread" slice must
  // not hide a comment that belongs to it.
  useEffect(() => {
    if (relActive) setStatus("all");
  }, [relActive]);

  const visible = useMemo(
    () => relFilterRows(filterByDbDomain(rows, domain), (c) => c.id),
    [rows, domain, relFilterRows],
  );

  async function act(next: "acknowledged" | "applied" | "dismissed") {
    if (!active) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/comments/${active.id}`, "PATCH", {
        status: next,
      });
      setActive(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Comments</h1>
          <p>Notes for agents — ack, apply, or dismiss.</p>
        </div>
        <div style={{ display: "flex", gap: "0.55rem", alignItems: "center" }}>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as "unread" | "all")}
            style={{
              background: "var(--bg2)",
              color: "var(--ink)",
              border: "1px solid var(--line)",
              borderRadius: 8,
              padding: "0.35rem 0.6rem",
            }}
          >
            <option value="unread">Unread</option>
            <option value="all">All statuses</option>
          </select>
          <DomainFilter value={domain} onChange={setDomain} />
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={visible.length} noun="Comments" />

      {visible.length === 0 ? (
        <div className="empty">No comments in this filter.</div>
      ) : (
        <div className="list">
          {visible.map((c) => (
            <article key={c.id} className="card">
              <div className="meta">
                <DomainChip code={c.domain} />{" "}
                <span data-testid="comment-actor">
                  {actorStamp({
                    runtimeId: c.author_runtime_id,
                    userId: c.author_user_id,
                    at: c.created_at,
                    runtimes: runtimeNames,
                  })}
                </span>{" "}
                · {c.status}
              </div>
              <p style={{ marginTop: 0, whiteSpace: "pre-wrap" }}>{c.body}</p>
              {c.status === "unread" || c.status === "acknowledged" ? (
                <div className="actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setActive(c)}
                  >
                    Actions
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(active)}
        title="Comment actions"
        onClose={() => !busy && setActive(null)}
        footer={
          <button type="button" className="btn" onClick={() => setActive(null)}>
            Close
          </button>
        }
      >
        {active ? (
          <>
            <p style={{ whiteSpace: "pre-wrap", marginTop: 0 }}>{active.body}</p>
            <div className="action-stack">
              {active.status === "unread" ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void act("acknowledged")}
                >
                  Acknowledge
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-good"
                disabled={busy}
                onClick={() => void act("applied")}
              >
                Mark applied
              </button>
              <button
                type="button"
                className="btn btn-bad"
                disabled={busy}
                onClick={() => void act("dismissed")}
              >
                Dismiss
              </button>
            </div>
          </>
        ) : null}
      </Modal>
    </>
  );
}
