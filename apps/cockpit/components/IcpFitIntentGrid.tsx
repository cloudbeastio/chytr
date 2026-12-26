"use client";

import { useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { NameButton } from "@/components/ui/NameButton";
import { apiGet } from "@/lib/api/client";
import type { FitIntentRow } from "@/app/cockpit/api/icp-fit-intent/route";

const TIERS = ["A", "B", "C", "DQ"] as const;
const INTENTS = ["active", "none"] as const;
const CELL_PREVIEW = 6;

const TIER_LABEL: Record<(typeof TIERS)[number], string> = {
  A: "A — strong fit",
  B: "B — plausible fit",
  C: "C — weak fit",
  DQ: "Disqualified",
};

/** Fit x Intent 2x2 (T####### Phase 2 item 9) — drives SDR prioritization:
 * A/B x active-intent is the queue worth working first. Reads
 * `account_fit_intent_v` via /cockpit/api/icp-fit-intent. */
export function IcpFitIntentGrid() {
  const drawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<FitIntentRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiGet<{ rows: FitIntentRow[] }>(
          "/cockpit/api/icp-fit-intent",
        );
        setRows(data.rows);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setRows([]);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const grid = useMemo(() => {
    const cells = new Map<string, FitIntentRow[]>();
    for (const tier of TIERS) {
      for (const intent of INTENTS) {
        cells.set(`${tier}:${intent}`, []);
      }
    }
    for (const r of rows) {
      const tier = (r.icp_tier || "").toUpperCase();
      const intent = r.intent_level === "active" ? "active" : "none";
      if (!TIERS.includes(tier as (typeof TIERS)[number])) continue;
      cells.get(`${tier}:${intent}`)?.push(r);
    }
    return cells;
  }, [rows]);

  return (
    <section className="panel" style={{ marginTop: "1.5rem" }}>
      <div className="panel-head">
        <div>
          <h2>Fit × Intent</h2>
          <p>
            Scored accounts by ICP tier and decaying intent (active = a
            substantive/transactional touch in roughly the last two weeks).
            A/B × active is the SDR queue to work first.
          </p>
          <p className="mirror-count">{rows.length} scored accounts</p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      {loading && rows.length === 0 ? (
        <div className="empty">Loading…</div>
      ) : (
        <div className="table-wrap">
          <table className="data-table icp-fit-intent-grid">
            <thead>
              <tr>
                <th></th>
                {INTENTS.map((intent) => (
                  <th key={intent} style={{ textAlign: "center" }}>
                    Intent: {intent}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {TIERS.map((tier) => (
                <tr key={tier}>
                  <th style={{ textAlign: "left" }}>{TIER_LABEL[tier]}</th>
                  {INTENTS.map((intent) => {
                    const cell = grid.get(`${tier}:${intent}`) ?? [];
                    return (
                      <td key={intent} style={{ verticalAlign: "top" }}>
                        <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>
                          {cell.length}
                        </div>
                        {cell.slice(0, CELL_PREVIEW).map((a) => (
                          <div key={a.account_id}>
                            <NameButton
                              onOpen={() =>
                                drawer?.openEntity("accounts", a.account_id)
                              }
                            >
                              {a.name || a.slug || "account"}
                            </NameButton>
                          </div>
                        ))}
                        {cell.length > CELL_PREVIEW ? (
                          <div className="mirror-count">
                            +{cell.length - CELL_PREVIEW} more
                          </div>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
