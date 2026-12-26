"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import type { NotificationItem } from "@/lib/cbmainOps";

export function NotificationsPanel() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ unread: number; items: NotificationItem[] }>(
        "/cockpit/api/notifications",
      );
      setItems(res.items || []);
      setUnread(res.unread ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function resolve(id: string, status: "read" | "dismissed") {
    setBusy(id);
    setError(null);
    try {
      await apiSend(`/cockpit/api/notifications/${id}`, "PATCH", { status });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Notifications</h1>
          <p>
            Unread inbox · <span className="mono">{unread}</span> open
          </p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      {items.length === 0 ? (
        <div className="empty">All clear — no notifications.</div>
      ) : (
        <div className="list">
          {items.map((n) => (
            <article key={n.id} className="card notif-row">
              <div>
                <h3 className={n.severity ? `sev-${n.severity}` : undefined}>
                  {n.title || "Notification"}
                </h3>
                {n.body ? <p className="task-desc">{n.body}</p> : null}
                <div className="meta">
                  {n.created_at
                    ? new Date(n.created_at).toLocaleString()
                    : "—"}
                  {n.kind ? ` · ${n.kind}` : ""}
                </div>
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy === n.id}
                  onClick={() => void resolve(n.id, "read")}
                >
                  Read
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy === n.id}
                  onClick={() => void resolve(n.id, "dismissed")}
                >
                  Dismiss
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
