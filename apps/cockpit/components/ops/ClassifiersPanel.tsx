"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type {
  ClassifierConfidenceBucket,
  ClassifierGateMix,
  ClassifierStatsRow,
} from "@/lib/cbmainOps";

const GATE_ORDER: Array<{ key: keyof ClassifierGateMix; label: string }> = [
  { key: "auto", label: "Auto" },
  { key: "hold", label: "Hold" },
  { key: "escalate", label: "Escalate" },
  { key: "blocked_by_rule", label: "Blocked by rule" },
];

function gateChipClass(key: keyof ClassifierGateMix): string {
  if (key === "auto") return "chip chip-ok";
  if (key === "escalate") return "chip chip-crit";
  if (key === "blocked_by_rule") return "chip chip-warn";
  return "chip"; // hold — the expected steady state while thresholds sit at 1.0
}

function formatWhen(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatPct(n: number | null): string {
  if (n == null) return "—";
  return `${Math.round(n * 100)}%`;
}

function formatCost(n: number | null): string {
  if (n == null) return "—";
  return `$${n.toFixed(n < 1 ? 4 : 2)}`;
}

function formatTokens(n: number | null): string {
  if (n == null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function errorTileKind(rate: number | null): "good" | "warn" | "crit" | undefined {
  if (rate == null) return undefined;
  if (rate === 0) return "good";
  if (rate < 0.1) return "warn";
  return "crit";
}

/** Ten deciles, 1..10, for a 0..1 confidence histogram bucketed by width_bucket. */
function ConfidenceHistogram({
  histogram,
}: {
  histogram: ClassifierConfidenceBucket[];
}) {
  if (histogram.length === 0) {
    return <p className="empty">No scored answers yet.</p>;
  }
  const byBucket = new Map(histogram.map((h) => [h.bucket, h.count]));
  const max = Math.max(1, ...histogram.map((h) => h.count));
  return (
    <div className="chips" aria-label="Confidence histogram, deciles 0.0–1.0">
      {Array.from({ length: 10 }, (_, i) => i + 1).map((bucket) => {
        const count = byBucket.get(bucket) ?? 0;
        const lo = ((bucket - 1) / 10).toFixed(1);
        const hi = (bucket / 10).toFixed(1);
        return (
          <span
            key={bucket}
            className="chip"
            title={`confidence ${lo}–${hi}: ${count} answer${count === 1 ? "" : "s"}`}
            style={{
              opacity: count === 0 ? 0.35 : 0.5 + (0.5 * count) / max,
            }}
          >
            {lo}–{hi}: {count}
          </span>
        );
      })}
    </div>
  );
}

function ClassifierCard({ row }: { row: ClassifierStatsRow }) {
  const gateEntries = GATE_ORDER.filter(({ key }) => (row.gate_mix[key] ?? 0) > 0);
  const hasCostOrTokens =
    row.cost_usd_total != null ||
    row.input_tokens_total != null ||
    row.output_tokens_total != null;

  return (
    <div className="panel-head" style={{ marginTop: "1.25rem" }}>
      <div>
        <h2>
          {row.flow_key}{" "}
          <span className={row.enabled ? "chip chip-ok" : "chip chip-off"}>
            {row.enabled ? "enabled" : "disabled"}
          </span>
        </h2>
        <p>{row.description}</p>
      </div>

      <div className="tiles">
        <Tile n={row.runs_24h} label="runs · 24h" />
        <Tile n={row.runs_7d} label="runs · 7d" />
        <Tile n={row.runs_all} label="runs · all time" />
        <Tile
          n={formatPct(row.error_rate)}
          label={`error rate (${row.error_count} of ${row.runs_all})`}
          kind={errorTileKind(row.error_rate)}
        />
        <Tile
          n={formatPct(row.shadow_disagreement_rate)}
          label={`shadow disagreement (${row.outcomes_n} outcome${row.outcomes_n === 1 ? "" : "s"})`}
          kind={
            row.shadow_disagreement_rate == null
              ? undefined
              : row.shadow_disagreement_rate > 0.2
                ? "warn"
                : "good"
          }
        />
        <Tile n={formatWhen(row.last_run_at)} label="last run" />
      </div>

      <div className="subhead">
        Gate verdict mix <span>{row.runs_all} decided run{row.runs_all === 1 ? "" : "s"}</span>
      </div>
      {gateEntries.length === 0 ? (
        <p className="empty">No gated answers yet.</p>
      ) : (
        <div className="chips">
          {gateEntries.map(({ key, label }) => (
            <span key={key} className={gateChipClass(key)}>
              {label}: {row.gate_mix[key]}
            </span>
          ))}
        </div>
      )}

      <div className="subhead">Confidence histogram</div>
      <ConfidenceHistogram histogram={row.confidence_histogram} />

      {hasCostOrTokens ? (
        <>
          <div className="subhead">Cost &amp; tokens</div>
          <div className="chips">
            <span className="chip">cost: {formatCost(row.cost_usd_total)}</span>
            <span className="chip">
              tokens in/out: {formatTokens(row.input_tokens_total)} /{" "}
              {formatTokens(row.output_tokens_total)}
            </span>
          </div>
        </>
      ) : null}

      <p className="mirror-count">
        <a href="/decisions">Open in Decisions →</a>
      </p>
    </div>
  );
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

/**
 * Per-classifier ("flow") usage stats — T#######. Embedded in
 * `ClassifiersSettings` (the "Automations → Classifiers" surface, T#######)
 * below the flow/question-set header; does not render its own page title.
 * Runs, gate-verdict mix, confidence, shadow-disagreement rate, and
 * cost/tokens where recorded — sourced from
 * `decisions.flows/runs/answers/gates/outcomes`. This stats block does not
 * mutate a flow — create/edit lives in `ClassifiersEditor`.
 */
export function ClassifiersPanel() {
  const [rows, setRows] = useState<ClassifierStatsRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ flows: ClassifierStatsRow[] }>(
        "/cockpit/api/classifiers/stats",
      );
      setRows(Array.isArray(res.flows) ? res.flows : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="subhead">Usage stats</div>

      {error ? <div className="error">{error}</div> : null}

      {loading && rows.length === 0 ? (
        <div className="empty">Loading classifiers…</div>
      ) : rows.length === 0 ? (
        <p className="empty">
          No classifiers registered yet — `decisions.flows` is empty.
        </p>
      ) : (
        rows.map((row) => <ClassifierCard key={row.flow_key} row={row} />)
      )}
    </>
  );
}
