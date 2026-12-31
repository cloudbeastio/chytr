"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DataTable } from "@/components/ui/DataTable";
import { apiGet, apiSend } from "@/lib/api/client";
import { type AgentRuntime } from "@/lib/cbmain";
import { taskPinHref } from "@/lib/navPrefs";
import { AGENT_RUNTIME_KIND_LABELS } from "@/lib/projects";

type Timers = {
  checkin_pending_escalate_hours: string;
  messaging_ack_escalate_minutes: string;
  messaging_joe_escalate_minutes: string;
};

type Config = {
  cos_runtime_id: string | null;
  cos_runtime: {
    id: string;
    name: string;
    runtime: string;
    enabled: boolean;
  } | null;
  timers: Timers;
};

type OpenRow = {
  id: string;
  short_id: string;
  status: string;
  title: string;
  created_at: string;
  assignee_runtime_id: string | null;
  assignee_runtime_name: string | null;
  assignee_runtime_kind: string | null;
  parent_task_id: string | null;
  parent_short_id: string | null;
  parent_title: string | null;
  ask: string | null;
  kind: string | null;
  context: string | null;
};

function runtimeLabel(kind: string | null | undefined): string {
  if (!kind) return "—";
  return AGENT_RUNTIME_KIND_LABELS[kind] ?? kind;
}

function ageLabel(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "—";
  const h = Math.floor(ms / 3_600_000);
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d`;
}

const OPEN_COLUMNS = [
  { key: "short_id", label: "Escalation" },
  { key: "parent", label: "Parent" },
  { key: "runtime", label: "CoS runtime" },
  { key: "status", label: "Status" },
  { key: "age", label: "Age" },
  { key: "ask", label: "Ask" },
  { key: "actions", label: "" },
];

export function EscalationsAdmin() {
  const [config, setConfig] = useState<Config | null>(null);
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [open, setOpen] = useState<OpenRow[]>([]);
  const [cosId, setCosId] = useState("");
  const [reassignOpen, setReassignOpen] = useState(false);
  const [hours, setHours] = useState("4");
  const [ackMin, setAckMin] = useState("30");
  const [joeMin, setJoeMin] = useState("30");
  const [resolveId, setResolveId] = useState<string | null>(null);
  const [resolveNote, setResolveNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const enabledRuntimes = useMemo(
    () => runtimes.filter((r) => r.enabled),
    [runtimes],
  );

  const fillConfig = useCallback((c: Config) => {
    setConfig(c);
    setCosId(c.cos_runtime_id ?? "");
    setHours(String(c.timers?.checkin_pending_escalate_hours ?? "4"));
    setAckMin(String(c.timers?.messaging_ack_escalate_minutes ?? "30"));
    setJoeMin(String(c.timers?.messaging_joe_escalate_minutes ?? "30"));
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    const [cfgRes, rtRes, openRes] = await Promise.all([
      apiGet<Config & { ok?: boolean }>("/cockpit/api/escalations/config"),
      apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes?all=1"),
      apiGet<{ escalations: OpenRow[] }>("/cockpit/api/escalations/open"),
    ]);
    fillConfig(cfgRes);
    setRuntimes(rtRes.runtimes ?? []);
    setOpen(openRes.escalations ?? []);
  }, [fillConfig]);

  useEffect(() => {
    void refresh().catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, [refresh]);

  async function saveSettings() {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{
        ok?: boolean;
        reassigned_count?: number;
      }>("/cockpit/api/escalations/config", "PATCH", {
        cos_runtime_id: cosId,
        reassign_open: reassignOpen,
        checkin_pending_escalate_hours: Number(hours),
        messaging_ack_escalate_minutes: Number(ackMin),
        messaging_joe_escalate_minutes: Number(joeMin),
      });
      const n = res.reassigned_count ?? 0;
      setOk(
        n > 0
          ? `Saved. Reassigned ${n} open escalation(s) and requested dispatch.`
          : "Escalation settings saved.",
      );
      setReassignOpen(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function reassignOne(id: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/escalations/${id}/reassign`, "POST");
      setOk("Reassigned to the current CoS runtime.");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function resolveOne() {
    if (!resolveId || !resolveNote.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/escalations/${resolveId}/resolve`, "POST", {
        resolution: resolveNote.trim(),
        outcome: "resolved",
      });
      setOk("Escalation resolved.");
      setResolveId(null);
      setResolveNote("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const currentCos = config?.cos_runtime_id ?? null;

  return (
  <div className="page-stack">
      <header className="page-header">
        <h1>Escalations</h1>
        <p className="muted">
          Default CoS runtime, escalation timers, and open escalation tickets.
          Changes apply to new escalations and check-in guards immediately.
        </p>
      </header>

      {error ? <p className="error">{error}</p> : null}
      {ok ? <p className="ok-banner">{ok}</p> : null}

      <section className="settings-card">
        <h2>Chief of staff agent (CoS)</h2>
        <p className="muted">
          Maps to <code className="mono">app_settings.escalation.cos_runtime_id</code> (
          <code className="mono">public.escalation_cos_runtime_id()</code>).
        </p>
        {config && !config.cos_runtime_id ? (
          <p className="warn-banner">
            No chief of staff agent is set. When an agent is blocked, its task waits for you. Choose an
            agent here and it answers blocked tasks first; it also gets the ones that are waiting now.
            {enabledRuntimes.length === 0 ? <> Add an agent under <Link href="/settings/agents">Agents</Link> first.</> : null}
          </p>
        ) : null}
        <label className="field">
          <span>Runtime</span>
          <select
            value={cosId}
            onChange={(e) => setCosId(e.target.value)}
            disabled={busy}
          >
            <option value="">Select…</option>
            {enabledRuntimes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} — {runtimeLabel(r.runtime)}
              </option>
            ))}
          </select>
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={reassignOpen}
            onChange={(e) => setReassignOpen(e.target.checked)}
            disabled={busy}
          />
          <span>Reassign currently open escalations to the new CoS</span>
        </label>
        <div className="form-actions">
          <button type="button" className="btn primary" disabled={busy || !cosId} onClick={() => void saveSettings()}>
            Save
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h2>Escalation timers</h2>
        <div className="form-grid">
          <label className="field">
            <span>Pending check-in escalate (hours)</span>
            <input
              type="number"
              min={1}
              step={1}
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>Unacked message → CoS (minutes)</span>
            <input
              type="number"
              min={1}
              step={1}
              value={ackMin}
              onChange={(e) => setAckMin(e.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field">
            <span>Unacked message → the operator (minutes)</span>
            <input
              type="number"
              min={1}
              step={1}
              value={joeMin}
              onChange={(e) => setJoeMin(e.target.value)}
              disabled={busy}
            />
          </label>
        </div>
        <p className="muted small">
          Timer keys: <code className="mono">checkin.pending_escalate_hours</code>,{" "}
          <code className="mono">messaging.ack_escalate_minutes</code>,{" "}
          <code className="mono">messaging.joe_escalate_minutes</code>. Save uses the
          CoS card above (one write).
        </p>
      </section>

      <section className="settings-card">
        <h2>Open escalations</h2>
        <DataTable columns={OPEN_COLUMNS} empty="No open escalation tasks.">
          {open.length === 0
            ? undefined
            : open.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={taskPinHref(r.id)} className="mono">
                      {r.short_id}
                    </Link>
                  </td>
                  <td>
                    {r.parent_task_id ? (
                      <Link href={taskPinHref(r.parent_task_id)}>
                        {r.parent_short_id ?? "Parent"} — {r.parent_title}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {r.assignee_runtime_name ?? "—"}
                    <span className="muted small">
                      {" "}
                      {runtimeLabel(r.assignee_runtime_kind)}
                    </span>
                  </td>
                  <td>{r.status}</td>
                  <td>{ageLabel(r.created_at)}</td>
                  <td title={r.context ?? undefined}>
                    {r.kind ? <span className="mono">{r.kind}: </span> : null}
                    {r.ask ?? r.title}
                  </td>
                  <td>
                    <span className="row-actions">
                      {currentCos &&
                      r.assignee_runtime_id &&
                      r.assignee_runtime_id !== currentCos ? (
                        <button
                          type="button"
                          className="btn small"
                          disabled={busy}
                          onClick={() => void reassignOne(r.id)}
                        >
                          Reassign to current CoS
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn small"
                        disabled={busy}
                        onClick={() => {
                          setResolveId(r.id);
                          setResolveNote("");
                        }}
                      >
                        Resolve…
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>

      {resolveId ? (
        <section className="settings-card" aria-labelledby="resolve-title">
          <h2 id="resolve-title">Resolve escalation</h2>
          <label className="field">
            <span>Resolution note</span>
            <textarea
              rows={4}
              value={resolveNote}
              onChange={(e) => setResolveNote(e.target.value)}
              disabled={busy}
            />
          </label>
          <div className="form-actions">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !resolveNote.trim()}
              onClick={() => void resolveOne()}
            >
              Resolve
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setResolveId(null)}
            >
              Cancel
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}