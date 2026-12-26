"use client";

import { DomainChip } from "@/components/DomainChip";
import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet, apiSend } from "@/lib/api/client";
import { actorStamp } from "@/lib/actorLabel";
import type { Comment } from "@/lib/types";
import { useRuntimeNames } from "@/components/useRuntimeNames";
import { TbFold } from "@/components/TbFold";

/** Thread + composer for comments linked to one task. */
export function TaskComments({
  taskId,
  domain,
}: {
  taskId: string;
  domain: string;
}) {
  const [rows, setRows] = useState<Comment[]>([]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runtimeNames = useRuntimeNames();

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        status: "all",
        related_type: "task",
        related_id: taskId,
        limit: "50",
      });
      const res = await apiGet<{ comments: Comment[] }>(
        `/cockpit/api/comments?${params}`,
      );
      setRows(res.comments || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(load);

  async function submit() {
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/comments", "POST", {
        body: body.trim(),
        domain,
        related: [{ type: "task", id: taskId }],
      });
      setBody("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <TbFold title="Comments">
      {error ? <div className="error">{error}</div> : null}
      {rows.length === 0 ? (
        <p className="tb-hint">No comments yet.</p>
      ) : (
        <ul className="tb-comment-list">
          {rows.map((c) => (
            <li key={c.id} className="tb-comment">
              <div className="tb-comment-meta">
                <DomainChip code={c.domain} />{" "}
                <span className="tb-comment-actor" data-testid="comment-actor">
                  {actorStamp({
                    runtimeId: c.author_runtime_id,
                    userId: c.author_user_id,
                    at: c.created_at,
                    runtimes: runtimeNames,
                  })}
                </span>{" "}
                <span className="tb-hint">· {c.status}</span>
              </div>
              <p className="tb-desc" style={{ whiteSpace: "pre-wrap" }}>
                {c.body}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="tb-inline-field" style={{ marginTop: "0.55rem" }}>
        <label htmlFor="tb-comment-body">Add comment</label>
        <textarea
          id="tb-comment-body"
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Note for you or the agent…"
          disabled={busy}
        />
        <div className="tb-actions" style={{ marginTop: "0.4rem" }}>
          <button
            type="button"
            className="tb-btn-p"
            disabled={busy || !body.trim()}
            onClick={() => void submit()}
          >
            {busy ? "Posting…" : "Post comment"}
          </button>
        </div>
      </div>
    </TbFold>
  );
}
