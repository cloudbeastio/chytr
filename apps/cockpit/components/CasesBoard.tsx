"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AccountPicker } from "@/components/AccountPicker";
import { EntitySelect } from "@/components/EntitySelect";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import { CASE_STATUSES, type CaseRecord } from "@/lib/cases";
import { legacyBareOpenId } from "@/lib/deepLink";

const SEARCH_DEBOUNCE_MS = 250;

const COLUMNS = [
  { key: "title", label: "Title" },
  { key: "account", label: "Account" },
  { key: "project", label: "Project" },
  { key: "status", label: "Status" },
  { key: "opened", label: "Opened" },
  { key: "updated", label: "Updated" },
  { key: "actions", label: "" },
];

function statusChipClass(status: string): string {
  if (status === "resolved" || status === "closed") return "ok";
  if (status === "waiting") return "warn";
  return "off";
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString();
}

/** Cases — list + drawer, per (internal agent config) (T#######).
 * Cases is not one of the six CRM entity tables (`lib/api/entityWrite.ts`
 * CRUD_TABLES) — no field-provenance chokepoint — so it opens as a
 * non-entity drawer (OpsRecordDrawer's CaseBody), same convention as
 * products / marketing assets / skills. */
export function CasesBoard() {
  const drawer = useEntityDrawerOptional();
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("all");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");

  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newAccountId, setNewAccountId] = useState("");
  const [newProjectId, setNewProjectId] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (status !== "all") params.set("status", status);
      if (q) params.set("q", q);
      const qs = params.toString();
      const res = await apiGet<{ cases: CaseRecord[] }>(
        qs ? `/cockpit/api/cases?${qs}` : "/cockpit/api/cases",
      );
      setCases(res.cases || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [status, q]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // T####### — only a legacy BARE `?open=<id>` is this board's own record.
    // A `<table>:<id>` ref belongs to EntityDrawerProvider; re-opening it here
    // as `cases` turned `accounts:<id>` into a 404.
    const id = legacyBareOpenId(window.location.search);
    if (id) drawer?.openEntity("cases", id);
  }, [drawer]);

  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("cases");
  const { filterRows: relFilterRows } = relFilter;

  const visibleCases = useMemo(
    () => relFilterRows(cases, (c) => c.id),
    [cases, relFilterRows],
  );

  function openCase(id: string) {
    drawer?.openEntity("cases", id);
  }

  async function createCase() {
    if (!newTitle.trim()) {
      setError("title is required");
      return;
    }
    if (!newAccountId) {
      setError("account is required");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/cases", "POST", {
        title: newTitle.trim(),
        account_id: newAccountId,
        project_id: newProjectId || undefined,
      });
      setShowCreate(false);
      setNewTitle("");
      setNewAccountId("");
      setNewProjectId("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }

  async function quickResolve(c: CaseRecord) {
    setError(null);
    setCases((prev) => prev.map((x) => (x.id === c.id ? { ...x, status: "resolved" } : x)));
    try {
      await apiSend(`/cockpit/api/cases/${c.id}`, "PATCH", { status: "resolved" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    }
  }

  const searching = Boolean(q);

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Cases</h1>
          <p>Lightweight support cases against an account or client project — click a row to open the case drawer.</p>
        </div>
        <div className="tb-spacer" />
        <div className="tb-filters">
          <label className="mirror-search">
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search cases…"
              aria-label="Search cases"
              autoComplete="off"
              spellCheck={false}
            />
            {searchInput ? (
              <button
                type="button"
                className="mirror-search-clear"
                onClick={() => {
                  setSearchInput("");
                  setQ("");
                }}
                aria-label="Clear search"
              >
                ×
              </button>
            ) : null}
          </label>
          <div className="tb-fld">
            <label htmlFor="cb-status">Status</label>
            <select id="cb-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All</option>
              {CASE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace("_", " ")}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? "Cancel" : "+ New case"}
        </button>
      </div>

      {showCreate ? (
        <div className="mirror-controls" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
          <label>
            Title{" "}
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. HOOLI Transact link-voiding bug"
            />
          </label>
          <AccountPicker label="Account" value={newAccountId} onChange={setNewAccountId} />
          <EntitySelect
            label="Project (optional)"
            table="projects"
            valueKey="id"
            value={newProjectId}
            onChange={setNewProjectId}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={creating}
            onClick={() => void createCase()}
          >
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
      ) : null}

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={visibleCases.length} noun="Cases" />

      {loading ? (
        <div className="empty">Loading cases…</div>
      ) : (
        <DataTable columns={COLUMNS} empty={searching ? `No cases match "${q}".` : "No cases in this filter."}>
          {visibleCases.length === 0
            ? undefined
            : visibleCases.map((c) => (
                <tr key={c.id} className="row-clickable" onClick={() => openCase(c.id)}>
                  <td>
                    <NameButton onOpen={() => openCase(c.id)}>{c.title}</NameButton>
                  </td>
                  <td>{c.account_name || "—"}</td>
                  <td>{c.project_name || "—"}</td>
                  <td>
                    <span className={`chip chip-${statusChipClass(c.status)}`}>{c.status.replace("_", " ")}</span>
                  </td>
                  <td>{formatDate(c.opened_at)}</td>
                  <td>{formatDate(c.updated_at)}</td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openCase(c.id)}
                      more={
                        c.status === "resolved" || c.status === "closed"
                          ? []
                          : [{ label: "Mark resolved", onClick: () => void quickResolve(c) }]
                      }
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}
    </div>
  );
}
