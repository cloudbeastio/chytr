"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { HomeGoalToggle } from "@/components/HomeGoalToggle";
import { useHomeGoals } from "@/components/homeGoalsStore";
import { useNavItems } from "@/components/navItemsStore";
import { homeGoalsCountLine } from "@/lib/homeGoals";
import { Modal } from "@/components/Modal";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  CHARTER_SCOPES,
  GOALS_ROLES,
  formatMetricValue,
  type CharterListItem,
  type CharterScope,
  type GoalsRole,
  type MetricCatalogItem,
  type MetricQueryResult,
} from "@/lib/goals";

const CHARTER_COLUMNS = [
  { key: "title", label: "Title" },
  { key: "scope", label: "Scope" },
  { key: "version", label: "Version" },
  { key: "status", label: "Status" },
  { key: "published", label: "Published" },
  { key: "actions", label: "" },
];

const METRIC_COLUMNS = [
  { key: "name", label: "Metric" },
  { key: "role", label: "Role" },
  { key: "value", label: "Value" },
  { key: "availability", label: "Availability" },
  { key: "actions", label: "" },
];

type Tab = "charters" | "metrics";

type DraftForm = {
  slug: string;
  scope: CharterScope;
  title: string;
  vision: string;
  metric_key: string;
  period: "week" | "month" | "quarter";
  accountable_role: GoalsRole;
  summary: string;
};

const EMPTY_DRAFT: DraftForm = {
  slug: "",
  scope: "CRO",
  title: "",
  vision: "",
  metric_key: "",
  period: "week",
  accountable_role: "CRO",
  summary: "",
};

export function GoalsBoard() {
  const drawer = useEntityDrawerOptional();
  const navItems = useNavItems();
  const homeGoals = useHomeGoals();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [desk, setDeskState] = useState<string>(searchParams.get("desk") || "all");
  const [desks, setDesks] = useState<{ id: string; name: string }[]>([]);
  const [deskNote, setDeskNote] = useState<string | null>(null);
  // `?tab=` picks the tab: a related link into this two-type page has to open on
  // the tab that holds the type it filtered. DERIVED, not seeded — a "View all
  // metrics" from a drawer already open on `/goals?tab=charters` is a
  // query-only navigation, so a `useState` initialiser would read the param
  // once on mount and then never see it change, leaving the user on the
  // charters tab under a metrics filter.
  const tab: Tab = searchParams.get("tab") === "metrics" ? "metrics" : "charters";
  const [role, setRole] = useState<string>("all");
  const [status, setStatus] = useState<string>("current");

  const [charters, setCharters] = useState<CharterListItem[]>([]);
  const [metrics, setMetrics] = useState<MetricCatalogItem[]>([]);
  const [values, setValues] = useState<Record<string, MetricQueryResult>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [draftOpen, setDraftOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftResult, setDraftResult] = useState<string | null>(null);

  /** Tab clicks write the param, so the URL stays the one source for `tab`. */
  const setTab = useCallback(
    (next: Tab) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === "charters") params.delete("tab");
      else params.set("tab", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const setDesk = useCallback(
    (next: string) => {
      setDeskState(next);
      const params = new URLSearchParams(searchParams.toString());
      if (next === "all") params.delete("desk");
      else params.set("desk", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  useEffect(() => {
    let cancelled = false;
    apiGet<{ projects?: { id: string; name: string | null }[] }>("/cockpit/api/projects")
      .then((d) => {
        if (cancelled) return;
        setDesks(
          (d.projects || [])
            .map((p) => ({ id: p.id, name: p.name || "(unnamed)" }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadCharters = useCallback(async () => {
    if (desk !== "all") {
      const data = await apiGet<{
        items: CharterListItem[];
        inherited?: boolean;
        source_desk_name?: string | null;
      }>(`/cockpit/api/goals/charters?project_id=${encodeURIComponent(desk)}`);
      setCharters(data.items || []);
      setDeskNote(
        data.inherited ? `Inherited from ${data.source_desk_name || "a parent desk"}` : null,
      );
      return;
    }
    setDeskNote(null);
    const params = new URLSearchParams();
    if (role !== "all") params.set("scope", role);
    if (status !== "current") params.set("status", status);
    const qs = params.toString();
    const data = await apiGet<{ items: CharterListItem[] }>(
      qs ? `/cockpit/api/goals/charters?${qs}` : "/cockpit/api/goals/charters",
    );
    setCharters(data.items || []);
  }, [role, status, desk]);

  const loadMetrics = useCallback(async () => {
    const params = new URLSearchParams();
    if (role !== "all") params.set("owning_role", role);
    const qs = params.toString();
    const data = await apiGet<{ items: MetricCatalogItem[] }>(
      qs ? `/cockpit/api/goals/metrics?${qs}` : "/cockpit/api/goals/metrics",
    );
    const items = data.items || [];
    setMetrics(items);
    const next: Record<string, MetricQueryResult> = {};
    await Promise.all(
      items.map(async (m) => {
        try {
          const q = await apiGet<{ result: MetricQueryResult }>(
            `/cockpit/api/goals/metrics/query?key=${encodeURIComponent(m.key)}`,
          );
          next[m.key] = q.result;
        } catch (e) {
          next[m.key] = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
    setValues(next);
  }, [role]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([loadCharters(), loadMetrics()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [loadCharters, loadMetrics]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCharter(id: string) {
    drawer?.openEntity("charters", id);
  }
  function openMetric(key: string) {
    drawer?.openEntity("metric_catalog", key);
  }

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  // Two types live on one page, so each tab carries its own filter; the one whose
  // target doesn't match the link stays inactive and passes its rows through.
  const charterRelFilter = useRelFilter("charters");
  const { filterRows: charterRelFilterRows } = charterRelFilter;
  const metricRelFilter = useRelFilter("metric_catalog");
  const { filterRows: metricRelFilterRows } = metricRelFilter;

  const visibleCharters = useMemo(
    () => charterRelFilterRows(charters, (c) => c.id),
    [charters, charterRelFilterRows],
  );

  // metric_catalog is keyed by `key` — its PK is (key, version), there is no id.
  const cards = useMemo(
    () => metricRelFilterRows(metrics, (m) => m.key),
    [metrics, metricRelFilterRows],
  );

  async function submitDraft() {
    setDraftBusy(true);
    setDraftError(null);
    setDraftResult(null);
    try {
      const sections = draft.vision.trim()
        ? [{ kind: "vision", sort_order: 0, body: draft.vision.trim() }]
        : [];
      const selected = metrics.find((m) => m.key === draft.metric_key);
      const measures = selected
        ? [
            {
              metric_key: selected.key,
              metric_version: selected.version,
              period: draft.period,
              accountable_role: draft.accountable_role,
              sort_order: 0,
            },
          ]
        : [];
      const res = await apiSend<{
        ok: boolean;
        approval_id: string;
        charter: { version: number };
      }>("/cockpit/api/goals/charters", "POST", {
        slug: draft.slug.trim().toLowerCase(),
        scope: draft.scope,
        title: draft.title.trim(),
        sections,
        measures,
        summary: draft.summary.trim() || undefined,
      });
      setDraftResult(
        `Draft v${res.charter.version} created — approval pending in /approvals. Stays inert until the operator publishes.`,
      );
      await loadCharters();
    } catch (e) {
      setDraftError(e instanceof Error ? e.message : String(e));
    } finally {
      setDraftBusy(false);
    }
  }

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Goals</h1>
          <p>
            Role charters and the built-in metric catalog. Name opens the shared drawer.
            Empty charters stay empty — a missing measure never renders as zero.
          </p>
          <p className="mirror-count">
            {loading ? "Loading…" : `${charters.length} charter${charters.length === 1 ? "" : "s"} · ${metrics.length} metrics`}
          </p>
          {navItems.enabled ? (
            <p className="mirror-count home-goals-count" data-testid="home-goals-count">
              {homeGoals.loaded ? homeGoalsCountLine(homeGoals.goals.length) : "Home goals…"}
              {homeGoals.loaded && homeGoals.goals.length === 0
                ? " · Home picks a goal automatically until you add one"
                : ""}
              {homeGoals.error && homeGoals.errorKey === null ? ` · ${homeGoals.error}` : ""}
            </p>
          ) : null}
        </div>
        <div className="tb-spacer" />
        <div className="tb-filters">
          <div className="tb-fld">
            <label htmlFor="goals-role">Role</label>
            <select id="goals-role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="all">All</option>
              {GOALS_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="goals-desk">Desk</label>
            <select id="goals-desk" value={desk} onChange={(e) => setDesk(e.target.value)}>
              <option value="all">All desks</option>
              {desks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          {tab === "charters" && desk === "all" ? (
            <div className="tb-fld">
              <label htmlFor="goals-status">Status</label>
              <select id="goals-status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="current">Current</option>
                <option value="published">Published</option>
                <option value="draft">Draft</option>
                <option value="all">All versions</option>
              </select>
            </div>
          ) : null}
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={() => { setDraft(EMPTY_DRAFT); setDraftError(null); setDraftResult(null); setDraftOpen(true); }}>
            + Propose charter
          </button>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {deskNote ? <p className="mirror-count">{deskNote}</p> : null}

      <div className="csuite-metric-grid" style={{ marginBottom: "1rem" }}>
        {cards.map((m) => {
          const result = values[m.key];
          const formatted = formatMetricValue(result);
          return (
            <div key={m.key} className="home-goal-tile">
            <button
              type="button"
              className="csuite-metric-card"
              style={{ textAlign: "left", cursor: "pointer" }}
              onClick={() => openMetric(m.key)}
            >
              <div className="csuite-metric-head">
                <span className="csuite-metric-label">{m.name}</span>
                <span className={`chip ${formatted.kind === "blocked" ? "chip-gap" : "chip-ok"}`}>
                  {m.owning_role}
                </span>
              </div>
              <div className="csuite-metric-value">{formatted.text}</div>
              <p className="muted csuite-metric-summary">
                {formatted.kind === "blocked"
                  ? m.blocked_reason || "not yet available"
                  : m.drilldown_note || m.key}
              </p>
            </button>
            {/* Sibling of the tile <button>, never nested inside it. */}
            <HomeGoalToggle metricKey={m.key} availability={m.availability} label={m.name} />
            </div>
          );
        })}
      </div>

      <div className="mirror-controls" style={{ marginBottom: "0.75rem", gap: "0.5rem" }}>
        <button
          type="button"
          className={tab === "charters" ? "btn btn-primary" : "btn"}
          onClick={() => setTab("charters")}
        >
          Charters
        </button>
        <button
          type="button"
          className={tab === "metrics" ? "btn btn-primary" : "btn"}
          onClick={() => setTab("metrics")}
        >
          Catalog
        </button>
      </div>

      {tab === "charters" ? (
        <>
        <RelFilterBanner
          state={charterRelFilter}
          shown={visibleCharters.length}
          noun="Charters"
        />
        <DataTable columns={CHARTER_COLUMNS} empty="No charters yet — propose a draft. Empty is empty, not zero.">
          {visibleCharters.length === 0
            ? undefined
            : visibleCharters.map((c) => (
                <tr key={c.id} className="row-clickable" onClick={() => openCharter(c.id)}>
                  <td>
                    <NameButton onOpen={() => openCharter(c.id)}>{c.title || "(untitled)"}</NameButton>
                  </td>
                  <td>{c.scope}</td>
                  <td>v{c.version}</td>
                  <td>{c.status}</td>
                  <td>{c.published_at ? new Date(c.published_at).toLocaleDateString() : "—"}</td>
                  <td className="td-actions" onClick={(e) => e.stopPropagation()}>
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openCharter(c.id)}
                      more={[{ label: "Copy slug", onClick: () => void navigator.clipboard.writeText(c.slug) }]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
        </>
      ) : (
        <>
        <RelFilterBanner
          state={metricRelFilter}
          shown={cards.length}
          noun="Metrics"
        />
        <DataTable columns={METRIC_COLUMNS} empty="No catalog rows.">
          {cards.length === 0
            ? undefined
            : cards.map((m) => {
                const formatted = formatMetricValue(values[m.key]);
                return (
                  <tr key={m.key} className="row-clickable" onClick={() => openMetric(m.key)}>
                    <td>
                      <NameButton onOpen={() => openMetric(m.key)}>{m.name}</NameButton>
                    </td>
                    <td>{m.owning_role}</td>
                    <td>{formatted.text}</td>
                    <td>{m.availability === "not_yet_available" ? "not yet available" : "available"}</td>
                    <td className="td-actions" onClick={(e) => e.stopPropagation()}>
                      <RowActions primaryLabel="Open" onPrimary={() => openMetric(m.key)} />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
        </>
      )}

      <Modal
        open={draftOpen}
        title="Propose a charter version"
        onClose={() => setDraftOpen(false)}
        size="wide"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDraftOpen(false)}>
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={draftBusy || !draft.slug.trim() || !draft.title.trim()}
              onClick={() => void submitDraft()}
            >
              {draftBusy ? "Submitting…" : "Submit for approval"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label>
            Slug
            <input
              type="text"
              value={draft.slug}
              onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value }))}
              placeholder="e.g. cro"
            />
          </label>
          <label>
            Scope
            <select
              value={draft.scope}
              onChange={(e) => setDraft((d) => ({ ...d, scope: e.target.value as CharterScope }))}
            >
              {CHARTER_SCOPES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label>
            Title
            <input
              type="text"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
            />
          </label>
          <label>
            Vision (optional)
            <textarea
              rows={4}
              value={draft.vision}
              onChange={(e) => setDraft((d) => ({ ...d, vision: e.target.value }))}
            />
          </label>
          <label>
            Pin a measure (optional)
            <select
              value={draft.metric_key}
              onChange={(e) => setDraft((d) => ({ ...d, metric_key: e.target.value }))}
            >
              <option value="">None</option>
              {metrics.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.name} ({m.key})
                </option>
              ))}
            </select>
          </label>
          <label>
            Measure period
            <select
              value={draft.period}
              onChange={(e) => setDraft((d) => ({ ...d, period: e.target.value as DraftForm["period"] }))}
            >
              <option value="week">week</option>
              <option value="month">month</option>
              <option value="quarter">quarter</option>
            </select>
          </label>
          <label>
            Accountable role
            <select
              value={draft.accountable_role}
              onChange={(e) => setDraft((d) => ({ ...d, accountable_role: e.target.value as GoalsRole }))}
            >
              {GOALS_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label>
            Approval summary
            <textarea
              rows={2}
              value={draft.summary}
              onChange={(e) => setDraft((d) => ({ ...d, summary: e.target.value }))}
            />
          </label>
          {draftError ? <div className="error">{draftError}</div> : null}
          {draftResult ? <div className="mirror-count">{draftResult}</div> : null}
        </div>
      </Modal>
    </div>
  );
}
