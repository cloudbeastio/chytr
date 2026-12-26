"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet } from "@/lib/api/client";
import {
  CONTENT_STATUSES,
  CONTENT_TYPES,
  MARKETING_CONTENT_PAGE_LIMIT,
  type ContentChannel,
  type MarketingContentListItem,
} from "@/lib/marketingContentList";

type ApiPayload = {
  ok: boolean;
  items: MarketingContentListItem[];
  total: number | null;
  returned: number;
  limit: number;
  offset: number;
  next_offset: number;
  has_more: boolean;
  channels: ContentChannel[];
};

const STATUS_LABELS: Record<string, string> = {
  planned: "Planned",
  drafted: "Drafted",
  review: "Review",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
};

const TYPE_LABELS: Record<string, string> = {
  blog: "Blog",
  x_post: "X post",
  instagram: "Instagram",
  tiktok: "TikTok",
  meme: "Meme",
  weekly_update: "Weekly update",
  quarterly_pillar: "Quarterly pillar",
  newsletter: "Newsletter",
};

const COLUMNS = [
  { key: "title", label: "Title" },
  { key: "type", label: "Type" },
  { key: "status", label: "Status" },
  { key: "channel", label: "Channel" },
  { key: "when", label: "Scheduled / Published" },
  { key: "link", label: "Link" },
  { key: "actions", label: "" },
];

function toggleInSet(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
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

export function MarketingContentBoard() {
  const drawer = useEntityDrawerOptional();
  const [statusSet, setStatusSet] = useState<Set<string>>(new Set());
  const [typeSet, setTypeSet] = useState<Set<string>>(new Set());
  const [channel, setChannel] = useState<string>("");
  const [after, setAfter] = useState<string>("");
  const [before, setBefore] = useState<string>("");
  const [rows, setRows] = useState<MarketingContentListItem[]>([]);
  const [channels, setChannels] = useState<ContentChannel[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const buildUrl = useCallback(
    (nextOffset: number) => {
      const params = new URLSearchParams();
      if (statusSet.size) params.set("status", [...statusSet].join(","));
      if (typeSet.size) params.set("type", [...typeSet].join(","));
      if (channel) params.set("channel", channel);
      if (after) params.set("after", new Date(after).toISOString());
      if (before) params.set("before", new Date(before).toISOString());
      params.set("limit", String(MARKETING_CONTENT_PAGE_LIMIT));
      params.set("offset", String(nextOffset));
      return `/cockpit/api/marketing-content?${params.toString()}`;
    },
    [statusSet, typeSet, channel, after, before],
  );

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    setError(null);
    try {
      const data = await apiGet<ApiPayload>(buildUrl(offset));
      setRows((prev) => [...prev, ...data.items]);
      setTotal(data.total);
      setHasMore(data.has_more);
      setOffset(data.next_offset);
      setChannels(data.channels);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }, [buildUrl, offset]);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiGet<ApiPayload>(buildUrl(0));
        setRows(data.items);
        setTotal(data.total);
        setHasMore(data.has_more);
        setOffset(data.next_offset);
        setChannels(data.channels);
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
  const relFilter = useRelFilter("marketing_content_items");
  const { filterRows: relFilterRows } = relFilter;

  // Server-paginated: this narrows the pages already fetched, so a related row
  // further down the list only appears after "Load more". The banner's `shown`
  // vs. the edge count is what makes that visible rather than silent.
  const visibleRows = useMemo(
    () => relFilterRows(rows, (r) => r.id),
    [rows, relFilterRows],
  );

  function openItem(id: string) {
    drawer?.openEntity("marketing_content_item", id);
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Marketing — Content</h1>
          <p>
            Blog, X, Instagram, TikTok, and meme content produced by the
            Marketing Engine. Read-only — the engine is the only writer.
          </p>
          {relFilter.active ? null : total != null ? (
            <p className="mirror-count">
              Showing {rows.length} of {total}
            </p>
          ) : rows.length > 0 ? (
            <p className="mirror-count">Showing {rows.length}</p>
          ) : null}
        </div>
      </div>

      <div className="type-tabs activities-filter-row" role="group" aria-label="Status">
        {CONTENT_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={statusSet.has(s)}
            className={statusSet.has(s) ? "active" : undefined}
            onClick={() => setStatusSet((prev) => toggleInSet(prev, s))}
          >
            {STATUS_LABELS[s] || s}
          </button>
        ))}
      </div>

      <div className="type-tabs activities-filter-row" role="group" aria-label="Content type">
        {CONTENT_TYPES.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={typeSet.has(t)}
            className={typeSet.has(t) ? "active" : undefined}
            onClick={() => setTypeSet((prev) => toggleInSet(prev, t))}
          >
            {TYPE_LABELS[t] || t}
          </button>
        ))}
      </div>

      <div className="mirror-controls">
        <label>
          Channel{" "}
          <select value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">All channels</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          From{" "}
          <input
            type="date"
            value={after}
            onChange={(e) => setAfter(e.target.value)}
          />
        </label>
        <label>
          To{" "}
          <input
            type="date"
            value={before}
            onChange={(e) => setBefore(e.target.value)}
          />
        </label>
        {statusSet.size || typeSet.size || channel || after || before ? (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setStatusSet(new Set());
              setTypeSet(new Set());
              setChannel("");
              setAfter("");
              setBefore("");
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={visibleRows.length} noun="Content" />

      {loading && rows.length === 0 ? (
        <div className="empty">Loading content…</div>
      ) : (
        <DataTable columns={COLUMNS} empty="No content in this filter.">
          {visibleRows.length === 0
            ? undefined
            : visibleRows.map((item) => {
                const link = item.external_post_url || item.published_url;
                const when = item.published_at || item.scheduled_for;
                return (
                  <tr
                    key={item.id}
                    className="row-clickable"
                    onClick={() => openItem(item.id)}
                  >
                    <td>
                      <NameButton onOpen={() => openItem(item.id)}>
                        {item.title || "(untitled)"}
                      </NameButton>
                    </td>
                    <td>{TYPE_LABELS[item.content_type || ""] || item.content_type || "—"}</td>
                    <td>{STATUS_LABELS[item.status || ""] || item.status || "—"}</td>
                    <td>{item.channel_label || "—"}</td>
                    <td>{formatWhen(when)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {link ? (
                        <a href={link} target="_blank" rel="noreferrer">
                          Open
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="td-actions">
                      <RowActions primaryLabel="Open" onPrimary={() => openItem(item.id)} />
                    </td>
                  </tr>
                );
              })}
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
