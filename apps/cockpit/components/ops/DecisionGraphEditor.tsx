"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import { DecisionFlowCreate } from "@/components/ops/DecisionFlowCreate";
import { DecisionGraphCanvas } from "@/components/ops/DecisionGraphCanvas";
import {
  ACT_ALLOWLIST_OPTIONS,
  ACT_TYPES,
  GATE_BANDS,
  actAllowlistFromServer,
  normalizeActPolicy,
  type ActType,
  type DecisionGraphDetail,
  type GateBand,
} from "@/lib/decisionsGraph";
import type { DecisionPath } from "@/lib/decisionPath";

/**
 * Shortcuts-shaped Trigger → Decide → Gate → Act editor over one
 * decision-graph flow (T####### / T#######). Fields stay staged until Save.
 * Test posts fixture answers and the canvas highlights the dry-run path.
 * flowKey "new" is the create form.
 */
export function DecisionGraphEditor({ flowKey }: { flowKey: string }) {
  if (flowKey === "new") return <DecisionFlowCreate />;
  return <DecisionGraphEditorBody flowKey={flowKey} />;
}

function DecisionGraphEditorBody({ flowKey }: { flowKey: string }) {
  const [detail, setDetail] = useState<DecisionGraphDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Staged draft state — not sent until Save.
  const [flowEnabled, setFlowEnabled] = useState(false);
  const [bindingEnabled, setBindingEnabled] = useState<Record<string, boolean>>({});
  const [thresholds, setThresholds] = useState<Record<string, number>>({});
  const [actions, setActions] = useState<Record<GateBand, ActType>>({
    auto: "none",
    hold: "none",
    escalate: "none",
    blocked_by_rule: "none",
  });
  const [allowlist, setAllowlist] = useState<ActType[]>([]);
  const [path, setPath] = useState<DecisionPath | null>(null);
  const [confidence, setConfidence] = useState("0.5");
  const [choiceByKey, setChoiceByKey] = useState<Record<string, string>>({});

  const applyDetail = useCallback((d: DecisionGraphDetail & { live_path?: DecisionPath }) => {
    setDetail(d);
    setFlowEnabled(Boolean(d.flow.enabled));
    const nextBindingEnabled: Record<string, boolean> = {};
    for (const b of d.model_bindings) nextBindingEnabled[b.instance_name] = b.enabled;
    setBindingEnabled(nextBindingEnabled);
    const norm = normalizeActPolicy(d.flow.act_policy);
    setThresholds(norm.thresholds);
    const nextActions = {} as Record<GateBand, ActType>;
    for (const band of GATE_BANDS) nextActions[band] = norm.actions[band].type;
    setActions(nextActions);
    setAllowlist(actAllowlistFromServer(d.flow.act_allowlist));
    setPath(d.live_path ?? null);
    const nextChoices: Record<string, string> = {};
    for (const [key, spec] of Object.entries(d.question_set?.questions ?? {})) {
      const first = spec.choices?.[0];
      if (first) nextChoices[key] = first;
    }
    setChoiceByKey(nextChoices);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ ok: true } & DecisionGraphDetail & { live_path?: DecisionPath }>(
        `/cockpit/api/decisions/graph/${encodeURIComponent(flowKey)}`,
      );
      applyDetail(res);
    } catch (e) {
      setDetail(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [flowKey, applyDetail]);

  useEffect(() => {
    void load();
  }, [load]);

  const canEdit = Boolean(detail?.can_edit);

  function toggleAllowlistEntry(entry: ActType, checked: boolean) {
    setAllowlist((prev) => {
      const next = checked ? [...new Set([...prev, entry])] : prev.filter((a) => a !== entry);
      // Keep the draft internally consistent: a band whose selected type is
      // no longer allow-listed resets to "none" client-side, so the PATCH
      // never asks the server to set a type that isn't in the same payload's
      // allowlist.
      if (!checked) {
        setActions((prevActions) => {
          const out = { ...prevActions };
          for (const band of GATE_BANDS) {
            if (out[band] === entry) out[band] = "none";
          }
          return out;
        });
      }
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        enabled: flowEnabled,
        act_policy: {
          thresholds,
          actions: Object.fromEntries(
            GATE_BANDS.map((band) => [band, { type: actions[band] }]),
          ),
        },
        act_allowlist: allowlist,
        binding_enabled: Object.entries(bindingEnabled).map(([instance_name, enabled]) => ({
          instance_name,
          enabled,
        })),
      };
      const res = await apiSend<{ ok: true } & DecisionGraphDetail & { live_path?: DecisionPath }>(
        `/cockpit/api/decisions/graph/${encodeURIComponent(flowKey)}`,
        "PATCH",
        body,
      );
      applyDetail(res);
      setNotice("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    const n = Number(confidence);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      setError("Confidence must be between 0 and 1.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const keys = Object.keys(detail?.question_set?.questions ?? {});
      const answers = (keys.length ? keys : ["outcome"]).map((question_key) => ({
        question_key,
        confidence: n,
        answer_choice: choiceByKey[question_key] || null,
      }));
      const res = await apiSend<DecisionPath>(
        `/cockpit/api/decisions/graph/${encodeURIComponent(flowKey)}/test`,
        "POST",
        { answers },
      );
      setPath(res);
      setNotice("Test dry-run. Nothing was executed.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !detail) {
    return <div className="empty">Loading decision graph…</div>;
  }
  if (error && !detail) {
    return <div className="error">{error}</div>;
  }
  if (!detail) return null;

  const { flow, question_set, model_bindings, worker, subject_kinds } = detail;
  const questionEntries = Object.entries(question_set?.questions ?? {});

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Decision graph · {flow.flow_key}</h1>
          <p>
            {flow.description || "No description."}{" "}
            <span className={flowEnabled ? "chip chip-ok" : "chip"}>
              {flowEnabled ? "enabled" : "disabled"}
            </span>
          </p>
          {canEdit ? (
            <p>
              <button
                type="button"
                className="linkish"
                disabled={busy}
                onClick={() => setFlowEnabled((v) => !v)}
              >
                {flowEnabled ? "Disable flow" : "Enable flow"} (staged — click Save)
              </button>
            </p>
          ) : (
            <p className="muted">Read-only — admin required to edit.</p>
          )}
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {notice ? <p className="hint">{notice}</p> : null}

      <DecisionGraphCanvas path={path} />

      <div className="card">
        <h3>Test</h3>
        <p className="hint">
          Dry-run the saved thresholds against a fixture. Save first if you changed them.
          Highlights the path. Does not call a provider or write a run.
        </p>
        <label className="field">
          <span>Confidence (all questions)</span>
          <input
            type="number"
            step={0.01}
            min={0}
            max={1}
            value={confidence}
            onChange={(e) => setConfidence(e.target.value)}
          />
        </label>
        {questionEntries.map(([key, spec]) =>
          spec.choices && spec.choices.length > 0 ? (
            <label className="field" key={key}>
              <span>{key}</span>
              <select
                value={choiceByKey[key] ?? spec.choices[0]}
                onChange={(e) => setChoiceByKey((prev) => ({ ...prev, [key]: e.target.value }))}
              >
                {spec.choices.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
          ) : null,
        )}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void runTest()}>
            {busy ? "Working…" : "Test"}
          </button>
        </div>
      </div>

      {/* Trigger */}
      <div className="card">
        <span className="chip">trigger</span>
        <h3>Trigger</h3>
        <p className="muted">
          {worker
            ? `${worker.slug} · ${worker.schedule || "schedule unknown"}${
                worker.max_work_units != null ? ` · up to ${worker.max_work_units}/run` : ""
              }${worker.enabled ? "" : " · off"}`
            : "No worker bound — dash."}
        </p>
        <p className="muted">
          Fires on: {subject_kinds.length ? subject_kinds.join(", ") : "—"}
        </p>
        <p className="hint">Trigger wiring lives in Supabase, not this editor.</p>
      </div>

      {/* Decide */}
      <div className="card">
        <span className="chip">decide</span>
        <h3>Decide</h3>
        {model_bindings.length === 0 ? (
          <p className="muted">No model bindings for this flow.</p>
        ) : (
          <ul className="plain-list">
            {model_bindings.map((b) => (
              <li key={b.id}>
                <strong>{b.instance_name}</strong> — {b.role} · {b.provider_key} · {b.model_id}
                {canEdit ? (
                  <>
                    {" "}
                    <label className="field checkbox" style={{ display: "inline-flex" }}>
                      <input
                        type="checkbox"
                        checked={bindingEnabled[b.instance_name] ?? b.enabled}
                        onChange={(e) =>
                          setBindingEnabled((prev) => ({
                            ...prev,
                            [b.instance_name]: e.target.checked,
                          }))
                        }
                      />
                      <span>enabled</span>
                    </label>
                  </>
                ) : (
                  <span className={b.enabled ? "chip chip-ok" : "chip"}>
                    {b.enabled ? "enabled" : "disabled"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {questionEntries.length ? (
          <p className="hint">
            {questionEntries
              .map(([key, spec]) => `${key} → ${(spec.choices ?? []).join(" | ") || spec.type}`)
              .join("; ")}
          </p>
        ) : null}
      </div>

      {/* Gate */}
      <div className="card">
        <span className="chip">gate</span>
        <h3>Gate</h3>
        <p className="hint">
          auto ≥ threshold, else hold. Escalate / blocked_by_rule are rule-gate outcomes, not set
          here.
        </p>
        {questionEntries.length === 0 ? (
          <p className="muted">No questions on this flow&apos;s question set.</p>
        ) : (
          questionEntries.map(([key]) => (
            <label className="field" key={key}>
              <span>{key} threshold</span>
              <input
                type="number"
                step={0.01}
                min={0}
                max={1}
                disabled={!canEdit}
                value={thresholds[key] ?? ""}
                onChange={(e) =>
                  setThresholds((prev) => ({
                    ...prev,
                    [key]: Number(e.target.value),
                  }))
                }
              />
            </label>
          ))
        )}
      </div>

      {/* Act */}
      <div className="card">
        <span className="chip">act</span>
        <h3>Act</h3>
        <div className="chips">
          {ACT_ALLOWLIST_OPTIONS.map((opt) => (
            <label className="field checkbox" key={opt} style={{ display: "inline-flex" }}>
              {canEdit ? (
                <input
                  type="checkbox"
                  checked={allowlist.includes(opt)}
                  onChange={(e) => toggleAllowlistEntry(opt, e.target.checked)}
                />
              ) : null}
              <span className={allowlist.includes(opt) ? "chip chip-ok" : "chip"}>{opt}</span>
            </label>
          ))}
        </div>
        {GATE_BANDS.map((band) => (
          <label className="field" key={band}>
            <span>{band}</span>
            <select
              disabled={!canEdit}
              value={actions[band]}
              onChange={(e) =>
                setActions((prev) => ({ ...prev, [band]: e.target.value as ActType }))
              }
            >
              {(["none", ...allowlist] as ActType[])
                .filter((t): t is ActType => (ACT_TYPES as readonly string[]).includes(t))
                .map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
            </select>
          </label>
        ))}
        <p className="hint">
          Test highlights the act for the winning gate. This screen does not fire it.
        </p>
      </div>

      {canEdit ? (
        <div className="card">
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
