"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { RelatedChips } from "@/components/RelatedChips";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet } from "@/lib/api/client";
import type { ActivityListItem } from "@/lib/activitiesList";
import { ACTIVITIES_PAGE_LIMIT } from "@/lib/activitiesList";
import {
  ACTIVITY_DATE_TABS,
  type ActivityDateTab,
} from "@/lib/timelineFormat";

type TypeBucket = "all" | "email" | "calendar" | "meetings" | "other";
type QualityBucket =
  | "all"
  | "substantive"
  | "transactional"
  | "notification"
  | "digest"
  | "noise";
type LinkedBucket = "all" | "yes" | "no";

type ApiPayload = {
  ok: boolean;
  activities: ActivityListItem[];
  total: number | null;
  returned: number;
  limit: number;
  offset: number;
  next_offset: number;
  has_more: boolean;
  range?: ActivityDateTab;
};

const TYPE_TABS: Array<{ key: TypeBucket; label: string }> = [
  { key: "all", label: "All" },
  { key: "email", label: "Email" },
  { key: "calendar", label: "Calendar" },
  { key: "meetings", label: "Meetings" },
  { key: "other", label: "Other" },
];

const QUALITY_TABS: Array<{ key: QualityBucket; label: string }> = [
  { key: "all", label: "All quality" },
  { key: "substantive", label: "Substantive" },
  { key: "transactional", label: "Transactional" },
  { key: "notification", label: "Notification" },
  { key: "digest", label: "Digest" },
  { key: "noise", label: "Noise" },
];

const LINKED_TABS: Array<{ key: LinkedBucket; label: string }> = [
  { key: "all", label: "All links" },
  { key: "yes", label: "Linked" },
  { key: "no", label: "Unlinked" },
];

const SEARCH_DEBOUNCE_MS = 250;

const COLUMNS = [
  { key: "when", label: "When" },
  { key: "summary", label: "Summary" },
  { key: "type", label: "Type" },
  { key: "quality", label: "Quality" },
  { key: "links", label: "Links" },
  { key: "actions", label: "" },
];

function activityLabel(type: string): string {
  const t = type.toLowerCase();
  if (t === "gmail_thread" || t === "email") return "email";
  if (t === "calendar_event") return "calendar";
  if (t === "meeting_note") return "meeting";
  if (t === "wiki_meeting_brief") return "brief";
  return t.replace(/_/g, " ");
}

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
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

export function ActivitiesBoard() {
  const drawer = useEntityDrawerOptional();
  // Default Today — same Pacific window as Timeline; trims far-future calendar noise.
  const [dateTab, setDateTab] = useState<ActivityDateTab>("today");
  const [typeTab, setTypeTab] = useState<TypeBucket>("all");
  const [qualityTab, setQualityTab] = useState<QualityBucket>("all");
  const [linkedTab, setLinkedTab] = useState<LinkedBucket>("all");
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<ActivityListItem[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const buildUrl = useCallback(
    (nextOffset: number) => {
      const params = new URLSearchParams();
      params.set("range", dateTab);
      if (typeTab !== "all") params.set("type", typeTab);
      if (qualityTab !== "all") params.set("quality", qualityTab);
      if (linkedTab !== "all") params.set("linked", linkedTab);
      if (q) params.set("q", q);
      params.set("limit", String(ACTIVITIES_PAGE_LIMIT));
      params.set("offset", String(nextOffset));
      return `/cockpit/api/activities?${params.toString()}`;
    },
    [dateTab, typeTab, qualityTab, linkedTab, q],
  );

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    setError(null);
    try {
      const data = await apiGet<ApiPayload>(buildUrl(offset));
      setRows((prev) => [...prev, ...data.activities]);
      setTotal(data.total);
      setHasMore(data.has_more);
      setOffset(data.next_offset);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [buildUrl, offset]);

  // Reset + fetch when filters change.
  useEffect(() => {
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiGet<ApiPayload>(buildUrl(0));
        setRows(data.activities);
        setTotal(data.total);
        setHasMore(data.has_more);
        setOffset(data.next_offset);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setRows([]);
        setTotal(null);
        setHasMore(false);
        setOffset(0);
      } finally {
        setLoading(false);
      }
    })();
  }, [buildUrl]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("activities");
  const { filterRows: relFilterRows, active: relActive } = relFilter;

  // The default Today window would hide nearly every related activity, which
  // are historical by nature; widen it once the related set takes over.
  useEffect(() => {
    if (relActive) setDateTab("all");
  }, [relActive]);

  // The list is server-paginated, so this can only narrow the page in hand —
  // the banner's `shown` is what tells the user how much of the edge is here.
  const visibleRows = useMemo(
    () => relFilterRows(rows, (a) => a.id),
    [rows, relFilterRows],
  );

  const dateLabel =
    ACTIVITY_DATE_TABS.find((t) => t.id === dateTab)?.label || dateTab;

  function openActivity(id: string) {
    drawer?.openEntity("activities", id);
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Activities</h1>
          <p>
            Emails, calendar events, and meetings — with CRM links resolved.
            Future events are hidden.
          </p>
          {total != null ? (
            <p className="mirror-count">
              Showing {visibleRows.length} of {total}
              {dateTab !== "all" ? ` · ${dateLabel}` : ""}
              {q ? ` for “${q}”` : ""}
            </p>
          ) : visibleRows.length > 0 ? (
            <p className="mirror-count">
              Showing {visibleRows.length}
              {dateTab !== "all" ? ` · ${dateLabel}` : ""}
              {q ? ` for “${q}”` : ""}
              {linkedTab !== "all" ? " (link filter — total not exact)" : ""}
            </p>
          ) : null}
        </div>
        <div className="mirror-controls">
          <label className="mirror-search">
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search summary…"
              aria-label="Search activities"
              autoComplete="off"
              spellCheck={false}
            />
            {searchInput ? (
              <button
                type="button"
                className="mirror-search-clear"
                onClick={() => {
                  setSearchInput("");
                  setQ("");
                }}
                aria-label="Clear search"
              >
                ×
              </button>
            ) : null}
          </label>
        </div>
      </div>

      <div className="type-tabs" role="tablist" aria-label="Date range">
        {ACTIVITY_DATE_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={dateTab === t.id}
            className={dateTab === t.id ? "active" : undefined}
            onClick={() => setDateTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="type-tabs activities-filter-row" role="tablist" aria-label="Activity type">
        {TYPE_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={typeTab === t.key}
            className={typeTab === t.key ? "active" : undefined}
            onClick={() => setTypeTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="type-tabs activities-filter-row" role="tablist" aria-label="Quality class">
        {QUALITY_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={qualityTab === t.key}
            className={qualityTab === t.key ? "active" : undefined}
            onClick={() => setQualityTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="type-tabs activities-filter-row" role="tablist" aria-label="Link filter">
        {LINKED_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={linkedTab === t.key}
            className={linkedTab === t.key ? "active" : undefined}
            onClick={() => setLinkedTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner
        state={relFilter}
        shown={visibleRows.length}
        noun="Activities"
      />

      {loading && rows.length === 0 ? (
        <div className="empty">Loading activities…</div>
      ) : (
        <DataTable
          columns={COLUMNS}
          empty="No activities in this filter."
        >
          {visibleRows.length === 0
            ? undefined
            : visibleRows.map((a) => (
                <tr
                  key={a.id}
                  className="row-clickable"
                  onClick={() => openActivity(a.id)}
                >
                  <td>{formatWhen(a.occurred_at)}</td>
                  <td>
                    <NameButton onOpen={() => openActivity(a.id)}>
                      {a.summary || "(no summary)"}
                    </NameButton>
                  </td>
                  <td>{activityLabel(a.type)}</td>
                  <td>{a.quality_class || "—"}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {a.links.length ? (
                      <RelatedChips
                        related={a.links.map((l) => ({
                          type: l.type,
                          id: l.id,
                          name: l.name,
                        }))}
                      />
                    ) : (
                      <span className="activity-unlinked">No CRM links</span>
                    )}
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openActivity(a.id)}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      )}

      {hasMore ? (
        <div className="activities-more">
          <button
            type="button"
            className="btn"
            disabled={loadingMore || loading}
            onClick={() => void loadMore()}
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : null}
    </>
  );
}
