"use client";

import { useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { LIST_STATE_LABELS, listReason, type ListStatus, type ListAddResult } from "@/lib/newsletterList";

/**
 * Campaign drawer: where each member stands with the campaign's Resend segment, and the button that puts
 * chosen members on it (T#######). The copying itself is a background job; nothing here sends an email.
 */

const STATE_ORDER = ["on_list","waiting","skipped","failed","removing","not_on_list"] as const;
const CHIP: Record<string, string> = {
  on_list: "chip-ok", waiting: "chip-warn", removing: "chip-warn",
  failed: "chip-crit", skipped: "chip-off", not_on_list: "chip-off",
};
const ENABLED = new Set(["not_on_list", "failed", "skipped"]);

export function NewsletterListSection({
  campaignId, reloadKey,
}: { campaignId: string; reloadKey?: number }) {
  const [status, setStatus] = useState<ListStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [segInput, setSegInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addResult, setAddResult] = useState<ListAddResult | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  const base = `/cockpit/api/campaigns/${campaignId}/sending-list`;

  useEffect(() => {
    let cancelled = false;
    apiGet<ListStatus>(base)
      .then((s) => { if (!cancelled) { setStatus(s); setError(null); } })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load");
      });
    return () => { cancelled = true; };
  }, [campaignId, reloadKey, base]);

  useOnDrawerRefresh(async () => {
    try {
      setStatus(await apiGet<ListStatus>(base));
    } catch {
      // Keep what is on screen; the next refresh tries again.
    }
  });

  if (!status) return error ? <div className="error">{error}</div> : null;

  if (!status.segment) {
    // Most campaigns are not newsletters, so this stays folded.
    return (
      <details className="drawer-section cm-add-section">
        <summary>Sending list: not set</summary>
        {error && <div className="error">{error}</div>}
        <p className="hint">Paste a Resend segment id to make this a newsletter campaign. New members are then copied to that segment.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <input aria-label="Resend segment id" value={segInput} onChange={(e) => setSegInput(e.target.value)} />
          <button
            type="button"
            className="btn"
            disabled={saving || !segInput.trim()}
            onClick={async () => {
              setSaving(true);
              setError(null);
              try {
                await apiSend(base, "PATCH", { segment_id: segInput.trim() });
                setSegInput("");
                const s = await apiGet<ListStatus>(base);
                setStatus(s);
              } catch (e: unknown) {
                setError(e instanceof Error ? e.message : "Save failed");
              } finally {
                setSaving(false);
              }
            }}
          >Save</button>
        </div>
      </details>
    );
  }

  const { total, totals, members, list_job, check } = status;
  const enabledMembers = members.filter((m) => ENABLED.has(m.state));
  const allSelected = enabledMembers.length > 0 && enabledMembers.every((m) => selected.has(m.member_id));

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(enabledMembers.map((m) => m.member_id)));
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const doCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      await apiSend(base + "/check", "POST", {});
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const s = await apiGet<ListStatus>(base);
        setStatus(s);
        if (s.segment && s.check?.finished_at) return;
      }
      setError("No answer from Resend yet. Open this campaign again in a minute.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Check failed");
    } finally {
      setChecking(false);
    }
  };

  const doAdd = async (ids: string[], overrideIds?: string[]) => {
    setAddBusy(true);
    setError(null);
    try {
      const res = await apiSend<ListAddResult>(base, "POST", {
        member_ids: ids,
        ...(overrideIds ? { override_ids: overrideIds } : {}),
      });
      setAddResult(res);
      setSelected(new Set());
      const s = await apiGet<ListStatus>(base);
      setStatus(s);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Add failed");
    } finally {
      setAddBusy(false);
    }
  };

  let summaryText = "";
  const overrideRows: { id: string; name: string; reason: string }[] = [];
  if (addResult) {
    const groups = new Map<string, number>();
    for (const r of addResult.results) {
      if (r.result === "needs_override") {
        const m = members.find((mm) => mm.member_id === r.member_id);
        overrideRows.push({ id: r.member_id, name: m?.name ?? r.member_id, reason: r.reason ?? "unknown" });
        continue;
      }
      const label = listReason(r.reason ?? null, null);
      const word = { waiting: "added", on_list: "on the list already", skipped: "skipped" }[r.result];
      const key = label ? `${word} (${label})` : word;
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    summaryText = [...groups.entries()].map(([k, n]) => `${n} ${k}`).join(", ") + (groups.size ? "." : "");
  }

  return (
    <section className="drawer-section cm-add-section">
      <div className="cm-add-section-head">
        <h3>Sending list</h3>
        <button
          type="button"
          className="btn"
          title="Reads the segment. Changes nothing in Resend."
          disabled={checking}
          onClick={() => void doCheck()}
        >
          {checking ? "Checking…" : "Check against Resend"}
        </button>
      </div>

      {error && <div className="error">{error}</div>}
      {check?.finished_at && check.error && <div className="error">{check.error}</div>}
      {check?.finished_at && !check.error && check.in_segment != null && check.matched != null && (
        <p className="hint">
          Resend has {check.in_segment} people in this segment. {check.matched} of them are members here.
        </p>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {STATE_ORDER.filter((s) => (totals[s] ?? 0) > 0).map((s) => (
          <span key={s} className={`chip ${CHIP[s]}`}>
            {LIST_STATE_LABELS[s]} {totals[s] ?? 0}
          </span>
        ))}
      </div>

      {list_job !== "on" && ((totals.waiting ?? 0) > 0 || (totals.removing ?? 0) > 0) && (
        <p className="hint">Waiting until the Newsletter list job is on. An admin turns it on under Queues.</p>
      )}

      <label style={{ display: "flex", gap: 6, alignItems: "center", margin: "8px 0" }}>
        <input type="checkbox" checked={allSelected} disabled={enabledMembers.length === 0} onChange={toggleAll} />
        Select everyone not on the list
      </label>

      <button
        type="button"
        className="btn btn-primary"
        disabled={selected.size === 0 || addBusy}
        onClick={() => void doAdd([...selected])}
      >
        Add to sending list{selected.size > 0 ? ` (${selected.size})` : ""}
      </button>

      {summaryText && <p className="hint">{summaryText}</p>}

      {overrideRows.length > 0 && (
        <ul className="cm-add-result-list">
          {overrideRows.map((r) => (
            <li key={r.id} className="cm-add-result">
              {r.name} is marked as {r.reason}, so lists skip them.{" "}
              <button type="button" className="btn" disabled={addBusy} onClick={() => void doAdd([r.id], [r.id])}>
                Add {r.name} anyway
              </button>
            </li>
          ))}
        </ul>
      )}

      <ul className="cm-add-list">
        {members.map((m) => {
          const reason = listReason(m.reason, m.detail);
          const enabled = ENABLED.has(m.state);
          return (
            <li key={m.member_id}>
              <label className="cm-add-row">
                <input
                  type="checkbox"
                  checked={selected.has(m.member_id)}
                  disabled={!enabled}
                  onChange={() => toggleOne(m.member_id)}
                />
                <span className="cm-add-main">
                  <span className="cm-add-name">{m.name}</span>
                  <span className="cm-add-sub">{m.email ?? "no email"}</span>
                </span>
                <span className="cm-add-tags">
                  <span className={`chip ${CHIP[m.state]}`}>{LIST_STATE_LABELS[m.state]}</span>
                  {reason && <span className="cm-add-sub">{reason}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      {total > members.length && (
        <p className="hint">Showing the first {members.length} of {total}.</p>
      )}
      <p className="hint">Adding someone here sends them no email. They get the next issue.</p>
    </section>
  );
}
