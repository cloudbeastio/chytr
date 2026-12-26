"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet } from "@/lib/api/client";
import type { DecisionRank1Row } from "@/lib/cbmainOps";

type GateBucket = "all" | "auto" | "hold" | "escalate" | "blocked_by_rule";
type AgreementBucket = "all" | "agree" | "disagree";

const GATE_TABS: Array<{ key: GateBucket; label: string }> = [
  { key: "all", label: "All gates" },
  { key: "auto", label: "Auto" },
  { key: "hold", label: "Hold" },
  { key: "escalate", label: "Escalate" },
  { key: "blocked_by_rule", label: "Blocked by rule" },
];

const AGREEMENT_TABS: Array<{ key: AgreementBucket; label: string }> = [
  { key: "all", label: "All" },
  { key: "disagree", label: "Shadow disagreement" },
  { key: "agree", label: "Agrees with live" },
];

const COLUMNS = [
  { key: "when", label: "When" },
  { key: "activity", label: "Activity" },
  { key: "quality", label: "Shadow vs. live" },
  { key: "confidence", label: "Confidence", align: "right" as const },
  { key: "gate", label: "Gate" },
  { key: "decision_record", label: "Decision record" },
  { key: "approval", label: "Approval" },
  { key: "actions", label: "" },
];

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatConfidence(c: number | null): string {
  if (c == null) return "—";
  return `${Math.round(c * 100)}%`;
}

function gateChipClass(verdict: string | null): string {
  if (verdict === "auto") return "chip chip-ok";
  if (verdict === "escalate") return "chip chip-crit";
  if (verdict === "blocked_by_rule") return "chip chip-warn";
  return "chip"; // hold — the expected steady state while every threshold sits at 1.0
}

export function DecisionsRank1Panel() {
  const drawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<DecisionRank1Row[]>([]);
  const [gateTab, setGateTab] = useState<GateBucket>("all");
  const [agreementTab, setAgreementTab] = useState<AgreementBucket>("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ rows: DecisionRank1Row[] }>(
        "/cockpit/api/decisions/rank1?limit=200",
      );
      setRows(Array.isArray(res.rows) ? res.rows : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openActivity(id: string) {
    drawer?.openEntity("activities", id);
  }

  const filtered = rows.filter((r) => {
    if (gateTab !== "all" && r.gate_verdict !== gateTab) return false;
    if (agreementTab === "disagree" && !r.shadow_disagreement) return false;
    if (agreementTab === "agree" && r.shadow_disagreement) return false;
    return true;
  });

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Decisions · Rank-1</h1>
          <p>
            Shadow classifier-first activity-quality proposals
            (`activity.quality`) — confidence, gate verdict, and whether a
            decision record or an Approvals row exists. Read-only: every
            action still happens in Approvals; nothing here auto-applies.
          </p>
          <p className="mirror-count">
            Showing {filtered.length} of {rows.length}
          </p>
        </div>
        <div>
          <button
            type="button"
            className="linkish"
            onClick={() => drawer?.openEntity("decisions", "activity.quality")}
          >
            Configure graph →
          </button>
        </div>
      </div>

      <div className="type-tabs" role="tablist" aria-label="Gate verdict">
        {GATE_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={gateTab === t.key}
            className={gateTab === t.key ? "active" : undefined}
            onClick={() => setGateTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        className="type-tabs activities-filter-row"
        role="tablist"
        aria-label="Agreement with live classifier"
      >
        {AGREEMENT_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={agreementTab === t.key}
            className={agreementTab === t.key ? "active" : undefined}
            onClick={() => setAgreementTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? <div className="error">{error}</div> : null}

      {loading && rows.length === 0 ? (
        <div className="empty">Loading Rank-1 decisions…</div>
      ) : (
        <DataTable
          columns={COLUMNS}
          empty="No Rank-1 shadow decisions recorded yet."
        >
          {filtered.length === 0
            ? undefined
            : filtered.map((r) => (
                <tr
                  key={r.run_id}
                  className="row-clickable"
                  onClick={() => openActivity(r.activity_id)}
                >
                  <td>{formatWhen(r.created_at)}</td>
                  <td>
                    <NameButton onOpen={() => openActivity(r.activity_id)}>
                      {r.activity_summary || "(no summary)"}
                    </NameButton>
                  </td>
                  <td>
                    <span title="Shadow decide() answer">
                      {r.quality_class || "—"}
                    </span>
                    {r.live_quality_class ? (
                      <span className="muted">
                        {" "}
                        · live: {r.live_quality_class}
                        {r.shadow_disagreement ? " ⚠" : ""}
                      </span>
                    ) : null}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {formatConfidence(r.confidence)}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <span className={gateChipClass(r.gate_verdict)}>
                      {r.gate_verdict || "—"}
                    </span>{" "}
                    <span className="muted">
                      @{r.gate_threshold != null ? r.gate_threshold : "—"}
                    </span>
                    {r.error ? (
                      <div className="muted">error: {r.error}</div>
                    ) : null}
                  </td>
                  <td>
                    {r.work_item_id ? (
                      <span className="chip chip-ok">present</span>
                    ) : (
                      <span
                        className="chip"
                        title="No ops.work_items join — expected for today's headless decision-worker runs, not a fleet-dispatched session"
                      >
                        missing (data-plane)
                      </span>
                    )}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {r.approval_id ? (
                      <a href="/approvals?view=list">
                        {r.approval_status || "pending"}
                      </a>
                    ) : (
                      <span className="muted">
                        not minted (shadow)
                      </span>
                    )}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openActivity(r.activity_id)}
                      more={
                        r.approval_id
                          ? [
                              {
                                label: "Open in Approvals",
                                onClick: () => {
                                  window.location.href = "/approvals?view=list";
                                },
                              },
                            ]
                          : []
                      }
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}
    </>
  );
}
