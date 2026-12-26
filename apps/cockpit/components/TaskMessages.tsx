"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import { formatPtTimestamp } from "@/lib/actorLabel";
import {
  messageChannelLabel,
  messageStateKind,
  messageStateLabel,
} from "@/lib/messageState";
import type { TaskMessage } from "@/lib/cbmain";

/** Read-only thread of per-work-item messages for one task (T#######). */
export function TaskMessages({ taskId }: { taskId: string }) {
  const [rows, setRows] = useState<TaskMessage[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ messages: TaskMessage[] }>(
        `/cockpit/api/tasks/${encodeURIComponent(taskId)}/messages`,
      );
      setRows(res.messages || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  // T#######: drawer Refresh refetches this panel in place.
  useOnDrawerRefresh(() => load());

  if (rows.length === 0 && !error) return null;

  return (
    <div className="tb-sect">
      <h4>Messages</h4>
      {error ? <div className="error">{error}</div> : null}
      <ul className="tb-comment-list">
        {rows.map((m) => (
          <li key={m.id} className="tb-comment">
            <div className="tb-comment-meta">
              <span className="tb-comment-actor">
                {m.from_name ?? m.from_label ?? "the operator"}
              </span>{" "}
              <span className="tb-hint">
                · {formatPtTimestamp(m.created_at)}
              </span>
              {m.urgency === "urgent" ? (
                <>
                  {" "}
                  <span className="chip chip-crit">Urgent</span>
                </>
              ) : null}{" "}
              <span className={`chip chip-${messageStateKind(m.state)}`}>
                {messageStateLabel({ ...m, channel: null })}
              </span>
              {messageChannelLabel(m.channel) ? (
                <>
                  {" "}
                  <span
                    className="chip chip-off"
                    data-testid="message-channel"
                    title="Delivery channel"
                  >
                    via {messageChannelLabel(m.channel)}
                  </span>
                </>
              ) : null}
            </div>
            <p className="tb-desc" style={{ whiteSpace: "pre-wrap" }}>
              {m.body}
            </p>
            {m.last_error ? <p className="tb-hint">{m.last_error}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
