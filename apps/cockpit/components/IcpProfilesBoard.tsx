"use client";

import { useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { Modal } from "@/components/Modal";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import type { IcpProfileListItem } from "@/app/cockpit/api/icp-profiles/route";

type ApiPayload = {
  ok: boolean;
  items: IcpProfileListItem[];
  total: number;
};

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "version", label: "Version" },
  { key: "owner", label: "Owner" },
  { key: "criteria", label: "Criteria" },
  { key: "actions", label: "" },
];

/** One-line preview of the freeform criteria jsonb for the list row — the
 * full object renders in the drawer via the generic field list. */
function criteriaPreview(criteria: Record<string, unknown> | null): string {
  if (!criteria) return "—";
  const parts = Object.entries(criteria)
    .filter(([, v]) => v != null && v !== "")
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join("/") : String(v)}`);
  return parts.length ? parts.join(" · ") : "—";
}

type DraftForm = {
  slug: string;
  name: string;
  criteria: string;
  profile_owner: string;
  review_due: string;
  summary: string;
};

const EMPTY_DRAFT: DraftForm = {
  slug: "",
  name: "",
  criteria: "{}",
  profile_owner: "",
  review_due: "",
  summary: "",
};

export function IcpProfilesBoard() {
  const drawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<IcpProfileListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [historyFor, setHistoryFor] = useState<IcpProfileListItem | null>(null);
  const [historyRows, setHistoryRows] = useState<IcpProfileListItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [draftOpen, setDraftOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftResult, setDraftResult] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<ApiPayload>("/cockpit/api/icp-profiles");
      setRows(data.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("icp_profiles");
  const { filterRows: relFilterRows } = relFilter;

  const visibleRows = useMemo(
    () => relFilterRows(rows, (p) => p.id),
    [rows, relFilterRows],
  );

  function openProfile(id: string) {
    drawer?.openEntity("icp_profile", id);
  }

  async function openHistory(p: IcpProfileListItem) {
    if (!p.slug) return;
    setHistoryFor(p);
    setHistoryLoading(true);
    try {
      const data = await apiGet<ApiPayload & { slug: string }>(
        `/cockpit/api/icp-profiles?slug=${encodeURIComponent(p.slug)}&history=1`,
      );
      setHistoryRows(data.items);
    } catch (e) {
      setHistoryRows([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setHistoryLoading(false);
    }
  }

  function startNewVersion(p?: IcpProfileListItem) {
    setDraftError(null);
    setDraftResult(null);
    if (p) {
      setDraft({
        slug: p.slug || "",
        name: p.name || "",
        criteria: JSON.stringify(p.criteria ?? {}, null, 2),
        profile_owner: p.profile_owner || "",
        review_due: p.review_due || "",
        summary: "",
      });
    } else {
      setDraft(EMPTY_DRAFT);
    }
    setDraftOpen(true);
  }

  async function submitDraft() {
    setDraftBusy(true);
    setDraftError(null);
    setDraftResult(null);
    try {
      let criteria: Record<string, unknown>;
      try {
        criteria = JSON.parse(draft.criteria || "{}");
      } catch {
        throw new Error("Criteria must be valid JSON.");
      }
      const res = await apiSend<{
        ok: boolean;
        approval_id: string;
        icp_profile: { version: number };
      }>("/cockpit/api/icp-profiles", "POST", {
        slug: draft.slug.trim().toLowerCase(),
        name: draft.name.trim(),
        criteria,
        profile_owner: draft.profile_owner.trim() || undefined,
        review_due: draft.review_due.trim() || undefined,
        summary: draft.summary.trim() || undefined,
      });
      setDraftResult(
        `Draft v${res.icp_profile.version} created — approval pending in /approvals. ` +
          "It stays inert until the operator approves the activation.",
      );
      await load();
    } catch (e) {
      setDraftError(e instanceof Error ? e.message : String(e));
    } finally {
      setDraftBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Marketing — ICP</h1>
          <p>
            Ideal Customer Profile definitions — marketing and SDR campaigns
            both draw from this set. Showing the active version of each slug;
            open History for the full version trail. Editing proposes a new
            draft version — activation is a the operator approval in /approvals, never
            inline.
          </p>
          {relFilter.active ? null : (
            <p className="mirror-count">Showing {rows.length}</p>
          )}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => startNewVersion()}
        >
          + New ICP
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={visibleRows.length} noun="ICP profiles" />

      {loading && rows.length === 0 ? (
        <div className="empty">Loading ICP profiles…</div>
      ) : (
        <DataTable columns={COLUMNS} empty="No ICP profiles.">
          {visibleRows.length === 0
            ? undefined
            : visibleRows.map((p) => (
                <tr
                  key={p.id}
                  className="row-clickable"
                  onClick={() => openProfile(p.id)}
                >
                  <td>
                    <NameButton onOpen={() => openProfile(p.id)}>
                      {p.name || "(untitled)"}
                    </NameButton>
                  </td>
                  <td>
                    v{p.version ?? 1}
                    {p.is_default ? " · Default" : ""}
                  </td>
                  <td>{p.profile_owner || "—"}</td>
                  <td>{criteriaPreview(p.criteria)}</td>
                  <td
                    className="td-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <RowActions
                      primaryLabel="Edit"
                      onPrimary={() => startNewVersion(p)}
                      more={[
                        { label: "History", onClick: () => openHistory(p) },
                        { label: "Open", onClick: () => openProfile(p.id) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}

      <Modal
        open={historyFor != null}
        title={`Version history — ${historyFor?.name ?? ""}`}
        onClose={() => setHistoryFor(null)}
      >
        {historyLoading ? (
          <div className="empty">Loading…</div>
        ) : (
          <DataTable
            columns={[
              { key: "version", label: "Version" },
              { key: "status", label: "Status" },
              { key: "activated", label: "Activated" },
              { key: "updated", label: "Updated" },
            ]}
            empty="No versions."
          >
            {historyRows.map((v) => (
              <tr key={v.id}>
                <td>v{v.version}</td>
                <td>{v.status}</td>
                <td>
                  {v.activated_at
                    ? new Date(v.activated_at).toLocaleDateString()
                    : "—"}
                </td>
                <td>
                  {v.updated_at
                    ? new Date(v.updated_at).toLocaleDateString()
                    : "—"}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </Modal>

      <Modal
        open={draftOpen}
        title="Propose an ICP version"
        onClose={() => setDraftOpen(false)}
        size="wide"
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setDraftOpen(false)}
            >
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={draftBusy || !draft.slug.trim() || !draft.name.trim()}
              onClick={() => void submitDraft()}
            >
              {draftBusy ? "Submitting…" : "Submit for approval"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label>
            Slug
            <input
              type="text"
              value={draft.slug}
              onChange={(e) =>
                setDraft((d) => ({ ...d, slug: e.target.value }))
              }
              placeholder="e.g. real-estate (existing slug = new version)"
            />
          </label>
          <label>
            Name
            <input
              type="text"
              value={draft.name}
              onChange={(e) =>
                setDraft((d) => ({ ...d, name: e.target.value }))
              }
            />
          </label>
          <label>
            Profile owner
            <input
              type="text"
              value={draft.profile_owner}
              onChange={(e) =>
                setDraft((d) => ({ ...d, profile_owner: e.target.value }))
              }
            />
          </label>
          <label>
            Review due
            <input
              type="date"
              value={draft.review_due}
              onChange={(e) =>
                setDraft((d) => ({ ...d, review_due: e.target.value }))
              }
            />
          </label>
          <label>
            Criteria (JSON)
            <textarea
              rows={12}
              value={draft.criteria}
              onChange={(e) =>
                setDraft((d) => ({ ...d, criteria: e.target.value }))
              }
              style={{ fontFamily: "monospace" }}
            />
          </label>
          <label>
            Approval summary (optional)
            <textarea
              rows={2}
              value={draft.summary}
              onChange={(e) =>
                setDraft((d) => ({ ...d, summary: e.target.value }))
              }
            />
          </label>
          {draftError ? <div className="error">{draftError}</div> : null}
          {draftResult ? <div className="mirror-count">{draftResult}</div> : null}
        </div>
      </Modal>
    </>
  );
}
