"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { HomeGoalToggle } from "@/components/HomeGoalToggle";
import { RelatedPanel } from "@/components/RelatedPanel";
import { apiGet } from "@/lib/api/client";
import {
  formatMetricValue,
  type CharterDetail,
  type MetricCatalogItem,
  type MetricQueryResult,
} from "@/lib/goals";

function Fields({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <dl className="drawer-dl">
      {rows.map((r) => (
        <div key={r.label} className="drawer-row">
          <dt>{r.label}</dt>
          <dd>{r.value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function openDrillItem(
  drawer: { openEntity: (table: string, id: string) => void } | null,
  item: Record<string, unknown>,
) {
  if (!drawer) return;
  const pairs: Array<[string, string]> = [
    ["activity_id", "activities"],
    ["deal_id", "deals"],
    ["project_id", "projects"],
    ["task_id", "tasks"],
    ["account_id", "accounts"],
    ["contact_id", "contacts"],
  ];
  for (const [key, table] of pairs) {
    const id = item[key];
    if (typeof id === "string" && id) {
      drawer.openEntity(table, id);
      return;
    }
  }
}

function MetricValueBlock({ result }: { result: MetricQueryResult | null | undefined }) {
  const formatted = formatMetricValue(result);
  return (
    <>
      <div className="csuite-metric-value">
        {formatted.text}
        {formatted.kind === "value" && result?.unit && result.unit !== "percent" ? (
          <span className="csuite-unit">{result.unit}</span>
        ) : null}
      </div>
      {result?.provisional ? (
        <p className="muted csuite-metric-summary">
          Provisional{result.provisional_note ? ` — ${result.provisional_note}` : ""}
        </p>
      ) : null}
      {formatted.kind === "blocked" && result?.blocked_reason ? (
        <p className="muted csuite-metric-summary">{result.blocked_reason}</p>
      ) : null}
    </>
  );
}

function DrilldownList({ items }: { items: Record<string, unknown>[] }) {
  const drawer = useEntityDrawerOptional();
  if (!items.length) return <p className="task-desc related-list-empty">No drilldown rows.</p>;
  return (
    <ul className="related-list">
      {items.slice(0, 40).map((item, i) => {
        const label =
          (typeof item.title === "string" && item.title) ||
          (typeof item.deal_name === "string" && item.deal_name) ||
          (typeof item.project_name === "string" && item.project_name) ||
          (typeof item.activity_id === "string" && `activity ${item.activity_id.slice(0, 8)}`) ||
          (typeof item.deal_id === "string" && `deal ${item.deal_id.slice(0, 8)}`) ||
          `row ${i + 1}`;
        const bits = Object.entries(item)
          .filter(([k, v]) => k !== "title" && k !== "deal_name" && v != null && typeof v !== "object")
          .slice(0, 4)
          .map(([k, v]) => `${k}: ${String(v)}`);
        return (
          <li key={i}>
            <button
              type="button"
              className="related-list-row"
              onClick={() => openDrillItem(drawer, item)}
              title="Open related record"
            >
              <span className="related-list-name">{label}</span>
              {bits.length ? <span className="muted dash-drill-secondary">{bits.join(" · ")}</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Charter drawer body — opens from the Goals list, never a standalone page. */
export function CharterBody({ id }: { id: string }) {
  const [detail, setDetail] = useState<CharterDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<CharterDetail & { ok: boolean }>(`/cockpit/api/goals/charters/${id}`);
      setDetail(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && !detail) return <div className="error">{error}</div>;
  if (!detail) return <p className="task-desc">Fetching charter…</p>;

  const { charter, sections, measures, method_task_ids, obstacle_task_ids } = detail;

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <h2 style={{ marginTop: 0 }}>{charter.title || "(untitled charter)"}</h2>
      <Fields
        rows={[
          { label: "Slug", value: charter.slug },
          { label: "Scope", value: charter.scope },
          { label: "Version", value: `v${charter.version}` },
          { label: "Status", value: charter.status },
          { label: "Published", value: charter.published_at ? new Date(charter.published_at).toLocaleString() : "" },
          { label: "Published by", value: charter.published_by || "" },
        ]}
      />

      <section className="drawer-section">
        <h3>Sections</h3>
        {sections.length === 0 ? (
          <p className="task-desc related-list-empty">No sections on this version.</p>
        ) : (
          sections.map((s) => (
            <div key={s.id} className="csuite-metric-card" style={{ marginBottom: "0.5rem" }}>
              <div className="csuite-metric-label">{s.kind}</div>
              <p className="muted csuite-metric-summary" style={{ whiteSpace: "pre-wrap" }}>
                {s.body || "—"}
              </p>
            </div>
          ))
        )}
      </section>

      <section className="drawer-section">
        <h3>Measures</h3>
        {measures.length === 0 ? (
          <p className="task-desc related-list-empty">No measures pinned on this version.</p>
        ) : (
          measures.map((m) => {
            const formatted = formatMetricValue(m.metric_value);
            return (
              <div key={m.id} className="csuite-metric-card" style={{ marginBottom: "0.5rem" }}>
                <div className="csuite-metric-head">
                  <EntityRef
                    table="metric_catalog"
                    id={m.metric_key}
                    label={m.metric_key}
                  />
                  <span className={`chip ${formatted.kind === "blocked" ? "chip-gap" : "chip-ok"}`}>
                    {m.accountable_role} · {m.period}
                  </span>
                </div>
                <MetricValueBlock result={m.metric_value} />
                <p className="muted csuite-metric-summary">
                  target {m.target ?? "—"}
                  {m.threshold != null ? ` · threshold ${m.threshold}` : ""}
                </p>
                <HomeGoalToggle
                  metricKey={m.metric_key}
                  availability={m.metric_value?.availability ?? null}
                  label={m.metric_key}
                />
              </div>
            );
          })
        )}
      </section>

      {/* T####### §4.2 — the Related panel is the LAST block of the body. It
          replaces the two hand-rolled "Method tasks" / "Obstacle tasks" lists
          that rendered `tid.slice(0, 8)`, a truncated uuid with no type and no
          title: the panel reads the same `charter_method_tasks` /
          `charter_obstacle_tasks` joins and labels each row `short_id · title`
          (`labelFor` in lib/relatedReader.ts), and adds the owning desk as a
          "Belongs to" link. `method_task_ids` / `obstacle_task_ids` stay in the
          payload — the counts below name what the panel should be showing, so
          a reader fetch that fails is visible rather than silent. */}
      {method_task_ids.length || obstacle_task_ids.length ? (
        <p className="task-desc">
          {method_task_ids.length} method · {obstacle_task_ids.length} obstacle
          {method_task_ids.length + obstacle_task_ids.length === 1
            ? " task linked"
            : " tasks linked"}
        </p>
      ) : null}
      <section className="drawer-section">
        <RelatedPanel table="charters" id={id} />
      </section>
    </>
  );
}

/** Metric catalog drawer — live query + drilldown, never a standalone page. */
export function MetricCatalogBody({ id }: { id: string }) {
  const [item, setItem] = useState<MetricCatalogItem | null>(null);
  const [result, setResult] = useState<MetricQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const cat = await apiGet<{ items: MetricCatalogItem[] }>(
        `/cockpit/api/goals/metrics?key=${encodeURIComponent(id)}`,
      );
      setItem(cat.items[0] ?? null);
      const q = await apiGet<{ result: MetricQueryResult }>(
        `/cockpit/api/goals/metrics/query?key=${encodeURIComponent(id)}`,
      );
      setResult(q.result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && !item) return <div className="error">{error}</div>;
  if (!item) return <p className="task-desc">Fetching metric…</p>;

  const formatted = formatMetricValue(result);

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <h2 style={{ marginTop: 0 }}>{item.name}</h2>
      <div style={{ margin: "0 0 0.75rem" }}>
        <HomeGoalToggle metricKey={item.key} availability={item.availability} label={item.name} />
      </div>
      <Fields
        rows={[
          { label: "Key", value: item.key },
          { label: "Role", value: item.owning_role },
          { label: "Unit", value: item.unit },
          { label: "Direction", value: item.direction },
          { label: "Availability", value: item.availability },
          { label: "Sources", value: item.source_tables.join(", ") },
        ]}
      />
      <section className="drawer-section">
        <h3>Current value</h3>
        <div className="csuite-metric-card">
          <div className="csuite-metric-head">
            <span className="csuite-metric-label">{item.name}</span>
            <span className={`chip ${formatted.kind === "blocked" ? "chip-gap" : "chip-ok"}`}>
              {formatted.kind === "blocked" ? "not yet available" : item.owning_role}
            </span>
          </div>
          <MetricValueBlock result={result} />
          {item.drilldown_note ? (
            <p className="muted csuite-metric-summary">{item.drilldown_note}</p>
          ) : null}
        </div>
      </section>
      <section className="drawer-section">
        <h3>Drilldown</h3>
        <DrilldownList items={result?.drilldown ?? []} />
      </section>
    </>
  );
}
