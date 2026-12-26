"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiSend } from "@/lib/api/client";
import { notifyDecisionFlowsChanged } from "@/lib/decisionFlowEvents";
import { ACT_ALLOWLIST_OPTIONS } from "@/lib/decisionsGraph";
import { validateDescription, validateFlowKey } from "@/lib/decisionPath";

/** Admin create. Lands disabled. The drawer (or /decisions) then opens the editor. */
export function DecisionFlowCreate() {
  const drawer = useEntityDrawerOptional();
  const router = useRouter();
  const pathname = usePathname();
  const [flowKey, setFlowKey] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const keyErr = validateFlowKey(flowKey);
    const descErr = validateDescription(description);
    if (keyErr || descErr) {
      setError(keyErr || descErr);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const key = flowKey.trim();
      await apiSend(`/cockpit/api/decisions/graph`, "POST", {
        flow_key: key,
        description: description.trim(),
      });
      notifyDecisionFlowsChanged();
      if (pathname?.startsWith("/decisions/")) {
        router.replace(`/decisions/${encodeURIComponent(key)}`);
      } else {
        drawer?.openEntity("decisions", key);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>New decision flow</h1>
          <p>Creates a disabled flow with one yes/no question. Thresholds start at 1.0. The act allowlist starts empty.</p>
        </div>
      </div>
      {error ? <div className="error">{error}</div> : null}
      <div className="card">
        <label className="field">
          <span>Flow key</span>
          <input
            value={flowKey}
            onChange={(e) => setFlowKey(e.target.value)}
            placeholder="team.routing"
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>Description</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What this flow decides"
          />
        </label>
        <div className="chips" data-act-allowlist="empty">
          {ACT_ALLOWLIST_OPTIONS.map((opt) => (
            <label className="field checkbox" key={opt} style={{ display: "inline-flex" }}>
              <input
                type="checkbox"
                checked={false}
                onChange={() => {
                  /* Create does not opt in. The saved flow stays empty until an admin checks it. */
                }}
                aria-label={opt}
              />
              <span className="chip">{opt}</span>
            </label>
          ))}
        </div>
        <p className="hint">
          mint_approval, enqueue, and patch stay unchecked. A new flow cannot act until an admin opts in on the saved flow.
        </p>
        <div className="actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </div>
    </>
  );
}
