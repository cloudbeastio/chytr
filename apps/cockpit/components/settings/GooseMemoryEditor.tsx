"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import { gooseApiPath, decideMemory } from "@/lib/goose/client";
import { useDomains } from "@/components/DomainsProvider";

// Settings → Goose, personal memory (T#######, design §4.1 `goose_memory`,
// §5.3 `goose/memory` + `goose/memory/[id]/decide`). Every user edits their
// own items only (RLS: user_id = auth.uid()). Goose proposes items as
// `pending`; only `kept` items are ever used in an answer.

type MemoryItem = {
  id: string;
  content: string;
  domain: string;
  status: "pending" | "kept";
  created_by?: "user" | "goose";
  created_at?: string;
};

type MemoryResponse = { items?: MemoryItem[] };

export function GooseMemoryEditor() {
  const { activeDomainOptions, domainLabel } = useDomains();
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDomains, setPendingDomains] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editDomain, setEditDomain] = useState("shared");
  const [newContent, setNewContent] = useState("");
  const [newDomain, setNewDomain] = useState("shared");

  const loadItems = useCallback(async () => {
    const res = await apiGet<MemoryResponse>(gooseApiPath("memory"));
    setItems(res.items ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<MemoryResponse>(gooseApiPath("memory"));
        if (!cancelled) {
          setItems(res.items ?? []);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyResponse = useCallback(
    async (res: MemoryResponse) => {
      if (res.items) {
        setItems(res.items);
      } else {
        await loadItems();
      }
    },
    [loadItems],
  );

  const handleAdd = useCallback(async () => {
    const trimmed = newContent.trim();
    if (!trimmed) {
      setError("Memory cannot be empty.");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<MemoryResponse>(
        gooseApiPath("memory"),
        "POST",
        { content: trimmed, domain: newDomain },
      );
      await applyResponse(res);
      setNewContent("");
      setOk("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [newContent, newDomain, applyResponse]);

  const handleEdit = useCallback(async () => {
    if (!editingId) return;
    const trimmed = editContent.trim();
    if (!trimmed) {
      setError("Memory cannot be empty.");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<MemoryResponse>(
        gooseApiPath("memory"),
        "PATCH",
        { id: editingId, content: trimmed, domain: editDomain },
      );
      await applyResponse(res);
      setEditingId(null);
      setEditContent("");
      setEditDomain("shared");
      setOk("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [editingId, editContent, editDomain, applyResponse]);

  const handleDelete = useCallback(
    async (id: string) => {
      if (!window.confirm("Delete this memory item?")) return;
      setBusy(true);
      setError(null);
      setOk(null);
      try {
        const res = await apiSend<MemoryResponse>(
          gooseApiPath("memory"),
          "DELETE",
          { id },
        );
        await applyResponse(res);
        setOk("Deleted.");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [applyResponse],
  );

  const handleDecide = useCallback(
    async (id: string, keep: boolean, domain?: string) => {
      setBusy(true);
      setError(null);
      setOk(null);
      try {
        await decideMemory(id, keep, domain);
        await loadItems();
        setOk(keep ? "Kept." : "Discarded.");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [loadItems],
  );

  const startEdit = (item: MemoryItem) => {
    setEditingId(item.id);
    setEditContent(item.content);
    setEditDomain(item.domain);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditContent("");
    setEditDomain("shared");
  };

  const pendingItems = items.filter((i) => i.status === "pending");
  const keptItems = items.filter((i) => i.status === "kept");
  // Active domains plus the row's own value, so an archived or not-yet-loaded
  // code still shows as selected instead of silently changing on save.
  const optionsFor = (current: string): string[] => {
    const opts = activeDomainOptions(current);
    return opts.includes(current) ? opts : [current, ...opts];
  };

  return (
    <>
      <section className="settings-card">
          <h2>Memory</h2>
          <p className="settings-hint">
            What Goose remembers about you. Goose only uses items you have kept. Up to 50 kept items, 500 characters each.
          </p>

          {error ? <div className="error">{error}</div> : null}
          {ok ? <div className="flash-ok">{ok}</div> : null}
          {loading ? <p className="muted">Loading…</p> : null}
          {!loading && items.length === 0 ? (
            <p className="muted">Nothing remembered yet.</p>
          ) : null}

          {pendingItems.length > 0 ? (
            <>
              <h3 style={{ fontSize: "0.92rem", margin: "0.6rem 0" }}>Waiting for your decision</h3>
              {pendingItems.map((item) => (
                <div key={item.id} className="settings-row" style={{ marginBottom: "0.6rem" }}>
                  <span style={{ flex: "1 1 16rem" }}>{item.content}</span>
                  <label htmlFor={`goose-mem-pending-${item.id}`} className="muted">
                    Domain
                  </label>
                  <select
                    id={`goose-mem-pending-${item.id}`}
                    value={pendingDomains[item.id] ?? item.domain}
                    onChange={(e) =>
                      setPendingDomains((prev) => ({
                        ...prev,
                        [item.id]: e.target.value,
                      }))
                    }
                  >
                    {optionsFor(pendingDomains[item.id] ?? item.domain).map((d) => (
                      <option key={d} value={d}>
                        {domainLabel(d)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void handleDecide(
                        item.id,
                        true,
                        pendingDomains[item.id] ?? item.domain,
                      )
                    }
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void handleDecide(item.id, false)}
                  >
                    Discard
                  </button>
                </div>
              ))}
            </>
          ) : null}

          {keptItems.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Memory</th>
                    <th>Domain</th>
                    <th aria-label="Actions"></th>
                  </tr>
                </thead>
                <tbody>
                  {keptItems.map((item) =>
                    editingId === item.id ? (
                      <tr key={item.id}>
                        <td>
                          <label htmlFor={`goose-mem-edit-${item.id}`} className="muted">
                            Content
                          </label>
                          <textarea
                            id={`goose-mem-edit-${item.id}`}
                            value={editContent}
                            maxLength={500}
                            rows={2}
                            onChange={(e) => setEditContent(e.target.value)}
                          />
                        </td>
                        <td>
                          <label htmlFor={`goose-mem-edit-domain-${item.id}`} className="muted">
                            Domain
                          </label>
                          <select
                            id={`goose-mem-edit-domain-${item.id}`}
                            value={editDomain}
                            onChange={(e) => setEditDomain(e.target.value)}
                          >
                            {optionsFor(editDomain).map((d) => (
                              <option key={d} value={d}>
                                {domainLabel(d)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn-link"
                            disabled={busy}
                            onClick={() => void handleEdit()}
                          >
                            Save
                          </button>{" "}
                          <button
                            type="button"
                            className="btn-link"
                            disabled={busy}
                            onClick={cancelEdit}
                          >
                            Cancel
                          </button>
                        </td>
                      </tr>
                    ) : (
                      <tr key={item.id}>
                        <td>{item.content}</td>
                        <td>
                          <span className="chip">{domainLabel(item.domain)}</span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => startEdit(item)}
                          >
                            Edit
                          </button>{" "}
                          <button
                            type="button"
                            className="btn-link"
                            disabled={busy}
                            onClick={() => void handleDelete(item.id)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="settings-grid" style={{ marginTop: "1rem" }}>
            <div className="form-field settings-span-2">
              <label htmlFor="goose-mem-new">New memory</label>
              <textarea
                id="goose-mem-new"
                value={newContent}
                maxLength={500}
                rows={2}
                placeholder="Something Goose should remember"
                onChange={(e) => setNewContent(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="goose-mem-new-domain">Domain</label>
              <select
                id="goose-mem-new-domain"
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
              >
                {optionsFor(newDomain).map((d) => (
                  <option key={d} value={d}>
                    {domainLabel(d)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="settings-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !newContent.trim()}
              onClick={() => void handleAdd()}
            >
              {busy ? "Saving…" : "Add"}
            </button>
          </div>
      </section>
    </>
  );
}
