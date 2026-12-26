"use client";

import { gooseApiPath } from "@/lib/goose/client";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";

// Settings → Goose → Learning (T#######, design §10.1 #5b, §5.3
// `goose/settings/learning`). Admin-only and read-only: the route runs
// requireAdmin() and returns goose_learning_aggregate, which is counts and
// rates only (no text, no user ids, buckets under 3 contributors suppressed).
// The aggregate's jsonb shape is not pinned in the design, so it is rendered
// generically: arrays of objects as tables, scalars as a summary line.

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function humanize(key: string): string {
  return key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function fmt(key: string, v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") {
    if (key.endsWith("_pct") || key.endsWith("_rate") || key.includes("pct")) {
      if (v <= 1) return `${Math.round(v * 100)}%`;
      return `${Math.round(v)}%`;
    }
    return String(v);
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

async function fetchAggregate(since: string): Promise<Record<string, unknown>> {
  const res = await apiGet<Record<string, unknown>>(
    gooseApiPath(`settings/learning?since=${encodeURIComponent(since)}`),
  );
  if (isPlainObject(res.aggregate)) return res.aggregate;
  if (isPlainObject(res.learning)) return res.learning;
  const rest: Record<string, unknown> = { ...res };
  delete rest.ok;
  return rest;
}

export function GooseLearningPanel() {
  const [since, setSince] = useState(
    () => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
  );
  const [payload, setPayload] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  // Load once on mount; later loads are the Refresh button, not each keystroke.
  const [initialSince] = useState(since);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const p = await fetchAggregate(initialSince);
        if (!cancelled) setPayload(p);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialSince]);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      setPayload(await fetchAggregate(since));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const entries = payload ? Object.entries(payload) : [];
  const arrayEntries = entries.filter(
    ([, v]) => Array.isArray(v) && v.length > 0 && v.every(isPlainObject),
  ) as [string, Record<string, unknown>[]][];
  const scalarEntries = entries.filter(
    ([, v]) =>
      typeof v === "string" || typeof v === "number" || typeof v === "boolean",
  ) as [string, string | number | boolean][];

  return (
    <>
      <section className="settings-card">
        <h2>Learning</h2>
        <p className="settings-hint">
          How people use Goose&apos;s task proposals, by project and field.
          Counts and rates only. No message text and no names. Groups with fewer
          than 3 people are left out.
        </p>

        {error ? <div className="error">{error}</div> : null}

        <div className="settings-row" style={{ marginBottom: "0.9rem" }}>
          <div className="form-field">
            <label htmlFor="goose-learning-since">Since</label>
            <input
              id="goose-learning-since"
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn"
            disabled={busy || !since}
            onClick={() => void refresh()}
          >
            {busy ? "Loading…" : "Refresh"}
          </button>
        </div>

        {!payload && !error ? <p className="muted">Loading…</p> : null}

        {payload ? (
          arrayEntries.length === 0 && scalarEntries.length === 0 ? (
            <p className="muted">No proposal activity in this period yet.</p>
          ) : (
            <>
              {arrayEntries.map(([key, rows]) => {
                const cols: string[] = [];
                for (const row of rows) {
                  for (const k of Object.keys(row)) {
                    if (!cols.includes(k)) cols.push(k);
                  }
                }
                return (
                  <div key={key}>
                    <h3 style={{ fontSize: "0.92rem", margin: "0.8rem 0 0.4rem" }}>{humanize(key)}</h3>
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            {cols.map((c) => (
                              <th key={c}>{humanize(c)}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row, i) => (
                            <tr key={i}>
                              {cols.map((c) => (
                                <td key={c}>{fmt(c, row[c])}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
              {scalarEntries.length > 0 ? (
                <div className="settings-grid">
                  {scalarEntries.map(([key, v]) => (
                    <div key={key}>
                      <span className="muted">{humanize(key)}</span>{" "}
                      <strong>{fmt(key, v)}</strong>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )
        ) : null}
      </section>
    </>
  );
}
