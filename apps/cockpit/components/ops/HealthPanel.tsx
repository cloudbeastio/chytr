"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { wikiUrl, type KbHealth } from "@/lib/cbmainOps";

function Tile({
  n,
  label,
  kind,
}: {
  n: string | number;
  label: string;
  kind?: "good" | "warn" | "crit";
}) {
  return (
    <div className="tile">
      <div className={`n ${kind || ""}`}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

export function HealthPanel() {
  const [k, setK] = useState<KbHealth>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ kb_health: KbHealth }>("/cockpit/api/health");
      setK(res.kb_health || {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const gapsCount = k.extraction_gaps?.count || 0;
  const hy = k.hygiene || {};
  const ec = hy.entity_counts || k.entity_counts || {};
  const dec = k.decisions || {};
  const gaps = k.extraction_gaps?.items || [];
  const last5 = dec.last_5 || [];

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>KG Health</h1>
          <p>Extraction gaps, graph hygiene, decision ledger.</p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <div className="tiles">
        <Tile
          n={gapsCount}
          label="unextracted calls (heuristic)"
          kind={gapsCount ? "crit" : "good"}
        />
        <Tile
          n={hy.needs_review_contacts ?? "?"}
          label="needs-review contacts"
          kind="warn"
        />
        <Tile
          n={hy.accounts_never_researched ?? "?"}
          label="accounts never researched"
          kind="warn"
        />
        <Tile
          n={hy.territories_mapped ?? 0}
          label="territories mapped"
          kind={hy.territories_mapped ? "good" : "crit"}
        />
        <Tile
          n={dec.pending_apply ?? 0}
          label="feedback pending apply"
          kind={dec.pending_apply ? "warn" : "good"}
        />
        <Tile
          n={k.approvals_pending ?? 0}
          label="approvals pending"
          kind={k.approvals_pending ? "warn" : "good"}
        />
      </div>

      <div className="subhead">
        Extraction backlog{" "}
        <span>briefs whose call date passed with no matching meeting note</span>
      </div>
      {gaps.length ? (
        <ul className="plain-list">
          {gaps.map((gap, i) => {
            const href = wikiUrl(gap.wiki_source_path);
            return (
              <li key={`${gap.title}-${i}`}>
                {gap.date ||
                  (gap.occurred_at
                    ? new Date(gap.occurred_at).toLocaleDateString()
                    : "—")}{" "}
                — {gap.title || "untitled"}
                {href ? (
                  <>
                    {" "}
                    (
                    <a href={href} target="_blank" rel="noreferrer">
                      brief
                    </a>
                    )
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="empty">
          No held-but-unextracted calls detected — extraction pipeline looks caught up.
        </p>
      )}

      <div className="subhead">Graph counts</div>
      <div className="chips">
        {Object.keys(ec).length === 0 ? (
          <span className="muted">No counts.</span>
        ) : (
          Object.entries(ec).map(([key, val]) => (
            <span key={key} className="chip">
              {key.replace(/_/g, " ")}: {val}
            </span>
          ))
        )}
      </div>

      <div className="subhead">
        Decision ledger <span>cockpit_feedback (wiki decisions mirror)</span>
      </div>
      <div className="chips">
        <span className="chip">total verdicts: {dec.total || 0}</span>
        <span className={`chip ${dec.pending_apply ? "chip-warn" : "chip-ok"}`}>
          pending apply: {dec.pending_apply || 0}
        </span>
      </div>

      {last5.length ? (
        <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Verdict</th>
                <th>Title</th>
                <th>Decided</th>
              </tr>
            </thead>
            <tbody>
              {last5.map((row, i) => (
                <tr key={`${row.title}-${i}`}>
                  <td>{row.type || "—"}</td>
                  <td>
                    <span
                      className={`chip ${
                        row.verdict === "approved"
                          ? "chip-ok"
                          : row.verdict === "rejected"
                            ? "chip-crit"
                            : "chip-warn"
                      }`}
                    >
                      {row.verdict || "—"}
                    </span>
                  </td>
                  <td>{row.title || "—"}</td>
                  <td>
                    {row.decided_at
                      ? new Date(row.decided_at).toLocaleString()
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">No decision rows yet — every approval verdict lands here.</p>
      )}

      {k.note ? <p className="task-desc" style={{ marginTop: "1rem" }}>{k.note}</p> : null}
    </>
  );
}
