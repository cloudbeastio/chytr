"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet, apiSend } from "@/lib/api/client";
import type { CaseRecord } from "@/lib/cases";

function statusChipClass(status: string): string {
  if (status === "resolved" || status === "closed") return "ok";
  if (status === "waiting") return "warn";
  return "off";
}

/**
 * Cases section for an account or project drawer (T#######). Lists cases
 * scoped to this host (`account_id` or `project_id`) with an inline "New
 * case" form. Writes go straight to /cockpit/api/cases — cases is not one of
 * the apply_field_write CRUD tables (see lib/cases.ts header), same
 * DB-direct-under-session-JWT discipline as CampaignProductsPanel /
 * DealLineItemsPanel.
 */
export function CasesPanel({
  accountId,
  projectId,
}: {
  accountId?: string;
  projectId?: string;
}) {
  const drawer = useEntityDrawerOptional();
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (accountId) params.set("account_id", accountId);
      if (projectId) params.set("project_id", projectId);
      const res = await apiGet<{ cases: CaseRecord[] }>(`/cockpit/api/cases?${params.toString()}`);
      setCases(res.cases || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [accountId, projectId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(load);

  async function addCase() {
    if (!title.trim()) {
      setError("title is required");
      return;
    }
    if (!accountId) {
      setError("this panel needs an account_id to create a case against");
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/cases", "POST", {
        title: title.trim(),
        account_id: accountId,
        project_id: projectId || undefined,
      });
      setTitle("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="drawer-section">
      <h3>Cases</h3>
      {error ? <div className="error">{error}</div> : null}
      {loading ? (
        <p className="task-desc">Fetching cases…</p>
      ) : cases.length === 0 ? (
        <p className="task-desc related-list-empty">No cases yet.</p>
      ) : (
        <ul className="related-list">
          {cases.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="related-list-row"
                onClick={() => drawer?.openEntity("cases", c.id)}
                title="Open in side panel"
              >
                <span className="related-list-name">
                  <span className={`chip chip-${statusChipClass(c.status)} related-list-chip`}>
                    {c.status.replace("_", " ")}
                  </span>
                  {c.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {accountId ? (
        <div className="mirror-controls" style={{ gap: "0.5rem", marginTop: "0.75rem" }}>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="New case title…"
            style={{ minWidth: 220 }}
          />
          <button type="button" className="btn btn-primary" disabled={adding} onClick={() => void addCase()}>
            {adding ? "Adding…" : "New case"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
