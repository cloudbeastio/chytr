"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type { DeliverablesHealth } from "@/lib/cbmainOps";

/**
 * Deliverables health tile on /health — Phase 4 of
 * (internal design doc)
 *
 * The tile mirrors the escalation policy so the colours mean the same thing the
 * pager does, rather than inventing a second opinion:
 *   S2, S3  -> crit (data-loss-adjacent, tier-1 immediately)
 *   S1      -> crit only on the 48h count; a fresh orphan is warn, because a
 *              deliverable legitimately exists for minutes before its link lands
 *   S4      -> warn at most; it is a REPORT and never escalates
 *   S5      -> warn; self-heals on the next daily reap
 *   S6      -> never a colour, it is a gauge
 */
function fmtBytes(n?: number | null): string {
  const b = Number(n || 0);
  if (!b) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), units.length - 1);
  const v = b / Math.pow(1024, i);
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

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

export function DeliverablesHealthTile() {
  const [d, setD] = useState<DeliverablesHealth | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ deliverables_health: DeliverablesHealth }>(
        "/cockpit/api/deliverables-health",
      );
      setD(res.deliverables_health || {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return null;
  if (!d) return null;

  const s1 = d.s1_orphan_ready_files ?? 0;
  const s1_48h = d.s1_orphan_ready_files_48h ?? 0;
  const s2 = d.s2_dangling_storage_paths ?? 0;
  const s3 = d.s3_unregistered_objects ?? 0;
  const s4 = d.s4_share_account_divergence ?? 0;
  const s5 = d.s5_stale_reserved_files ?? 0;
  const s6 = d.s6 || {};
  const families = s6.top_families || [];

  return (
    <div className="panel-head" style={{ marginTop: "1.25rem" }}>
      <div>
        <h2>Deliverables health</h2>
        <p>
          Storage of record for generated collateral. S2/S3 page immediately;
          S1 pages only after 48h; S4 and the size gauge never page.
        </p>
      </div>

      <div className="tiles">
        <Tile
          n={s1}
          label={s1_48h > 0 ? `unlinked (${s1_48h} over 48h)` : "unlinked deliverables"}
          kind={s1_48h > 0 ? "crit" : s1 > 0 ? "warn" : "good"}
        />
        <Tile
          n={s2}
          label="broken storage paths"
          kind={s2 > 0 ? "crit" : "good"}
        />
        <Tile
          n={s3}
          label="unregistered objects"
          kind={s3 > 0 ? "crit" : "good"}
        />
        <Tile
          n={s4}
          label="share/account divergence"
          kind={s4 > 0 ? "warn" : "good"}
        />
        <Tile
          n={s5}
          label="stale reserved (reaps daily)"
          kind={s5 > 0 ? "warn" : "good"}
        />
        <Tile n={fmtBytes(s6.total_bytes)} label={`bucket · ${s6.object_count ?? 0} objects`} />
      </div>

      {families.length ? (
        <>
          <div className="subhead">
            Largest families <span>bucket consumption, top 10</span>
          </div>
          <div className="chips">
            {families.map((f) => (
              <span key={f.family_slug} className="chip">
                {f.family_slug}: {fmtBytes(f.bytes)} ({f.objects})
              </span>
            ))}
          </div>
        </>
      ) : (
        <p className="empty">
          No deliverables in the bucket yet — the monitor is live and reading zero,
          which is the correct state until the first upload.
        </p>
      )}
    </div>
  );
}
