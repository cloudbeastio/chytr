"use client";

import { useEffect, useState } from "react";
import { DataTable } from "@/components/ui/DataTable";
import { apiGet } from "@/lib/api/client";
import type { WinRateRow } from "@/app/cockpit/api/icp-win-rate/route";

const COLUMNS = [
  { key: "quarter", label: "Quarter" },
  { key: "tier", label: "Tier" },
  { key: "won", label: "Won", align: "right" as const },
  { key: "lost", label: "Lost", align: "right" as const },
  { key: "rate", label: "Win rate", align: "right" as const },
];

function quarterLabel(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  return `Q${q} ${d.getUTCFullYear()}`;
}

/** Simple report card (T####### Phase 2 item 10) — win rate by ICP tier per
 * quarter, from `icp_win_rate_by_tier_quarter_v`. Read-only. */
export function IcpWinRateCard() {
  const [rows, setRows] = useState<WinRateRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiGet<{ rows: WinRateRow[] }>(
          "/cockpit/api/icp-win-rate",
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

  return (
    <section className="panel" style={{ marginTop: "1.5rem" }}>
      <div className="panel-head">
        <div>
          <h2>Win rate by tier</h2>
          <p>Closed deals with an ICP tier snapshot, grouped by quarter.</p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      {loading && rows.length === 0 ? (
        <div className="empty">Loading…</div>
      ) : (
        <DataTable
          columns={COLUMNS}
          empty="No closed deals carry an ICP tier snapshot yet."
        >
          {rows.length === 0
            ? undefined
            : rows.map((r, i) => (
                <tr key={`${r.quarter}-${r.icp_tier}-${i}`}>
                  <td>{quarterLabel(r.quarter)}</td>
                  <td>{r.icp_tier || "—"}</td>
                  <td style={{ textAlign: "right" }}>{r.won}</td>
                  <td style={{ textAlign: "right" }}>{r.lost}</td>
                  <td style={{ textAlign: "right" }}>
                    {r.win_rate_pct != null ? `${r.win_rate_pct}%` : "—"}
                  </td>
                </tr>
              ))}
        </DataTable>
      )}
    </section>
  );
}
