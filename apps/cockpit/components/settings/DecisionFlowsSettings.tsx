"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet } from "@/lib/api/client";
import { DECISION_FLOWS_CHANGED_EVENT } from "@/lib/decisionFlowEvents";
import type { DecisionFlowListRow } from "@/lib/decisionsGraph";

const COLUMNS = [
  { key: "flow_key", label: "Flow" },
  { key: "description", label: "Description" },
  { key: "enabled", label: "Status" },
  { key: "bindings", label: "Bindings" },
  { key: "updated_at", label: "Updated" },
  { key: "actions", label: "" },
];

type EnabledFilter = "all" | "enabled" | "disabled";

export function DecisionFlowsSettings() {
  const drawer = useEntityDrawerOptional();
  const [flows, setFlows] = useState<DecisionFlowListRow[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [enabled, setEnabled] = useState<EnabledFilter>("all");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        ok: true;
        flows: DecisionFlowListRow[];
        can_create: boolean;
      }>("/cockpit/api/decisions/graph");
      setFlows(res.flows ?? []);
      setCanCreate(Boolean(res.can_create));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    function onChanged() {
      void load();
    }
    window.addEventListener(DECISION_FLOWS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DECISION_FLOWS_CHANGED_EVENT, onChanged);
  }, [load]);

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return flows.filter((f) => {
      if (enabled === "enabled" && !f.enabled) return false;
      if (enabled === "disabled" && f.enabled) return false;
      if (!needle) return true;
      return `${f.flow_key} ${f.description ?? ""}`.toLowerCase().includes(needle);
    });
  }, [flows, q, enabled]);

  function openFlow(flowKey: string) {
    drawer?.openEntity("decisions", flowKey);
  }

  function openCreate() {
    drawer?.openEntity("decisions", "new");
  }

  const empty = loading
    ? "Loading decision flows…"
    : flows.length === 0
      ? "No decision flows yet."
      : "No flows match.";

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Decision Flows</h1>
          <p>
            Trigger → decide → gate → act, one row per flow. Named{" "}
            <em>Decision Flows</em> so it stays distinct from Workflows
            (workflow templates).
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          {canCreate ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              + New flow
            </button>
          ) : null}
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <section className="settings-card jobs-filters">
        <label className="field">
          <span>Search</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="flow key or description"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={enabled} onChange={(e) => setEnabled(e.target.value as EnabledFilter)}>
            <option value="all">all</option>
            <option value="enabled">enabled</option>
            <option value="disabled">disabled</option>
          </select>
        </label>
      </section>

      <section className="settings-card">
        <DataTable columns={COLUMNS} empty={empty}>
          {visible.length === 0
            ? undefined
            : visible.map((f) => (
                <tr
                  key={f.flow_key}
                  className="row-clickable"
                  onClick={() => openFlow(f.flow_key)}
                >
                  <td>
                    <NameButton onOpen={() => openFlow(f.flow_key)}>{f.flow_key}</NameButton>
                  </td>
                  <td>{f.description || "—"}</td>
                  <td>
                    <span className={f.enabled ? "chip chip-ok" : "chip"}>
                      {f.enabled ? "enabled" : "disabled"}
                    </span>
                  </td>
                  <td>{f.binding_count}</td>
                  <td>{f.updated_at ? f.updated_at.slice(0, 10) : "—"}</td>
                  <td className="td-actions">
                    <RowActions primaryLabel="Configure" onPrimary={() => openFlow(f.flow_key)} />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>
    </>
  );
}
