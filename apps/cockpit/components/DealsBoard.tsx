"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { DomainFilter } from "@/components/DomainFilter";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityCreateModal } from "@/components/entity/EntityCreateModal";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { apiGet, apiSend } from "@/lib/api/client";
import type { Domain } from "@/lib/domain";
import { filterByDbDomain } from "@/lib/domain";
import { useDomains } from "@/components/DomainsProvider";
import { DEAL_STAGES, dealLeadSourceLabel } from "@/lib/recordUpdateFields";
import { legacyBareOpenId } from "@/lib/deepLink";

export type DealBoardRow = {
  id: string;
  name: string;
  stage: string | null;
  status: string | null;
  amount_cents: number | null;
  value: number | null;
  account_id: string | null;
  account_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  /** True when linked campaign has exclude_deals_from_board. */
  campaign_exclude_deals: boolean;
  close_date: string | null;
  closed: boolean | null;
  lead_source?: string | null;
  updated_at: string | null;
  domain: string | null;
};

type CampaignOpt = { id: string; name: string; slug: string | null };

const STAGE_COLORS: Record<string, string> = {
  Lead: "var(--muted)",
  Qualification: "var(--cb)",
  Discovery: "var(--cb)",
  "Value Proposition": "var(--accent)",
  Proposal: "var(--accent)",
  Negotiate: "var(--shared)",
  Contract: "var(--shared)",
  "Closed Won": "var(--accent)",
  "Closed Lost": "var(--crit)",
};

const UNSTAGED = "__unstaged__";

type BoardView = "board" | "table";

const DEAL_TABLE_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "stage", label: "Stage" },
  { key: "amount", label: "Amount" },
  { key: "account", label: "Account" },
  { key: "campaign", label: "Campaign" },
  { key: "source", label: "Source" },
  { key: "close", label: "Close" },
  { key: "updated", label: "Updated" },
  { key: "actions", label: "" },
];

function formatAmount(d: DealBoardRow): string | null {
  const n =
    d.value ?? (d.amount_cents != null ? d.amount_cents / 100 : null);
  if (n == null || Number.isNaN(Number(n))) return null;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(Number(n));
}

export function DealsBoard({ userId: _userId }: { userId: string }) {
  const drawer = useEntityDrawerOptional();
  const { domainColor } = useDomains();
  const [deals, setDeals] = useState<DealBoardRow[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignOpt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [domain, setDomain] = useState<"all" | Domain>("all");
  const [campaignId, setCampaignId] = useState<string>("all");
  const [accountId, setAccountId] = useState<string>("all");
  const [showClosed, setShowClosed] = useState(false);
  /** Default on: hide deals whose campaign has exclude_deals_from_board. */
  const [excludedDeals, setExcludedDeals] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [view, setView] = useState<BoardView>("table");
  // Dashboard deep-link ?stalled=14d — open deals untouched for N days.
  const [stalledDays, setStalledDays] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        deals: DealBoardRow[];
        campaigns?: Array<{
          id: string;
          name?: string | null;
          slug?: string | null;
        }>;
      }>("/cockpit/api/sales?limit=500");
      setDeals(res.deals || []);
      setCampaigns(
        [...(res.campaigns || [])]
          .map((c) => ({
            id: c.id,
            name: c.name || c.id,
            slug: c.slug ?? null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // T####### — only a legacy BARE `?open=<id>` is this board's own record.
    // A `<table>:<id>` ref belongs to EntityDrawerProvider; re-opening it here
    // as `deals` turned `accounts:<id>` into a 404.
    const id = legacyBareOpenId(window.location.search);
    if (id) drawer?.openEntity("deals", id);
  }, [drawer]);

  useEffect(() => {
    const m = /^(\d+)d$/.exec(new URLSearchParams(window.location.search).get("stalled") ?? "");
    if (m) {
      setStalledDays(Number(m[1]));
      setShowClosed(false);
      setView("table");
    }
  }, []);

  // Reload when drawer closes after an edit — EntityDrawer has no onChanged
  // callback on the board, so poll lightly when the selected entity changes
  // via a focus/visibility refresh is overkill; operator can refresh filters.
  // Instead: listen for a custom event the drawer fires… if none, reload on
  // window focus while this page is mounted.
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const accounts = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of deals) {
      if (d.account_id && d.account_name) map.set(d.account_id, d.account_name);
    }
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [deals]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("deals");
  const { filterRows: relFilterRows, active: relActive } = relFilter;
  // The related set is what the user asked for, so the board's own default
  // hiding (closed deals, campaign-excluded deals) must not silently trim it.
  const showClosedEff = showClosed || relActive;
  const hideExcluded = excludedDeals && !relActive;

  const filtered = useMemo(() => {
    let list = filterByDbDomain(relFilterRows(deals, (d) => d.id), domain);
    if (campaignId === "none") {
      list = list.filter((d) => !d.campaign_id);
    } else if (campaignId !== "all") {
      list = list.filter((d) => d.campaign_id === campaignId);
    }
    if (accountId !== "all") {
      list = list.filter((d) => d.account_id === accountId);
    }
    if (!showClosedEff) {
      list = list.filter(
        (d) => d.stage !== "Closed Won" && d.stage !== "Closed Lost",
      );
    }
    if (hideExcluded) {
      list = list.filter((d) => !d.campaign_exclude_deals);
    }
    if (stalledDays != null) {
      // Board rows carry no last-activity timestamp; deals.updated_at is the
      // closest available signal, so "stalled" = open and not updated in N days.
      const cutoff = Date.now() - stalledDays * 86_400_000;
      list = list
        .filter((d) => d.stage !== "Closed Won" && d.stage !== "Closed Lost" && !d.closed)
        .filter((d) => !d.updated_at || Date.parse(d.updated_at) < cutoff)
        .sort(
          (a, b) =>
            (a.updated_at ? Date.parse(a.updated_at) : 0) -
            (b.updated_at ? Date.parse(b.updated_at) : 0),
        );
    }
    return list;
  }, [
    deals,
    domain,
    campaignId,
    accountId,
    showClosedEff,
    hideExcluded,
    stalledDays,
    relFilterRows,
  ]);

  const byCol = useMemo(() => {
    const map: Record<string, DealBoardRow[]> = {};
    for (const s of DEAL_STAGES) map[s] = [];
    map[UNSTAGED] = [];
    for (const d of filtered) {
      const stage = d.stage && map[d.stage] ? d.stage : UNSTAGED;
      map[stage].push(d);
    }
    return map;
  }, [filtered]);

  const columns = useMemo(() => {
    const cols: Array<{ key: string; label: string; color: string }> = [
      ...DEAL_STAGES.map((s) => ({
        key: s,
        label: s,
        color: STAGE_COLORS[s] || "var(--muted)",
      })),
    ];
    if ((byCol[UNSTAGED] || []).length > 0) {
      cols.push({
        key: UNSTAGED,
        label: "No stage",
        color: "var(--muted)",
      });
    }
    if (!showClosedEff) {
      return cols.filter(
        (c) => c.key !== "Closed Won" && c.key !== "Closed Lost",
      );
    }
    return cols;
  }, [byCol, showClosedEff]);

  function openDeal(id: string) {
    drawer?.openEntity("deals", id);
  }

  async function moveStage(deal: DealBoardRow, stage: string) {
    if (!stage || stage === deal.stage || stage === UNSTAGED) return;
    setMovingId(deal.id);
    setError(null);
    setDeals((prev) =>
      prev.map((d) =>
        d.id === deal.id
          ? {
              ...d,
              stage,
              closed: stage === "Closed Won" || stage === "Closed Lost",
            }
          : d,
      ),
    );
    try {
      await apiSend(`/cockpit/api/entities/deals/${deal.id}`, "PATCH", {
        fields: { stage },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    } finally {
      setMovingId(null);
    }
  }

  const createDefaults = useMemo(() => {
    if (campaignId === "all" || campaignId === "none") return undefined;
    const camp = campaigns.find((c) => c.id === campaignId);
    if (!camp?.slug) return undefined;
    return { campaign_id: camp.slug };
  }, [campaignId, campaigns]);

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Deals</h1>
          <p>
            Table of deals. Click a row to open the deal drawer; switch to
            Board for the kanban.
          </p>
        </div>
        <div className="tb-spacer" />
        <div className="tb-filters">
          {stalledDays != null ? (
            <button type="button" className="btn" onClick={() => setStalledDays(null)}>
              Stalled &gt;{stalledDays}d ✕
            </button>
          ) : null}
          <ViewToggle
            value={view}
            onChange={setView}
            options={[
              { id: "board", label: "Board" },
              { id: "table", label: "Table" },
            ]}
          />
          <div className="tb-fld tb-dom">
            <label>Domain</label>
            <DomainFilter value={domain} onChange={setDomain} />
          </div>
          <div className="tb-fld">
            <label htmlFor="db-fa">Account</label>
            <select
              id="db-fa"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="all">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="db-fc">Campaign</label>
            <select
              id="db-fc"
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
            >
              <option value="all">All campaigns</option>
              <option value="none">No campaign</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <label className="mirror-toggle" style={{ alignSelf: "end" }}>
            <input
              type="checkbox"
              checked={showClosed}
              onChange={(e) => setShowClosed(e.target.checked)}
            />
            Show closed
          </label>
          <label
            className="mirror-toggle"
            style={{ alignSelf: "end" }}
            title="When checked, hide deals linked to campaigns marked Filter related deals out of deals view"
          >
            <input
              type="checkbox"
              checked={excludedDeals}
              onChange={(e) => setExcludedDeals(e.target.checked)}
            />
            Excluded deals
          </label>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setCreateOpen(true)}
        >
          + New deal
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={filtered.length} noun="Deals" />

      {view === "table" ? (
        <DataTable
          columns={DEAL_TABLE_COLUMNS}
          empty="No deals in this filter."
        >
          {filtered.length === 0
            ? null
            : filtered.map((d) => {
                const amt = formatAmount(d);
                return (
                  <tr
                    key={d.id}
                    className="row-clickable"
                    style={{ opacity: movingId === d.id ? 0.55 : 1 }}
                    onClick={() => openDeal(d.id)}
                  >
                    <td>
                      <NameButton onOpen={() => openDeal(d.id)} record={{ table: "deals", id: d.id }}>
                        {d.name}
                      </NameButton>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <select
                        aria-label={`Stage for ${d.name}`}
                        value={d.stage || ""}
                        disabled={movingId === d.id}
                        onChange={(e) => void moveStage(d, e.target.value)}
                      >
                        <option value="" disabled>
                          Set stage…
                        </option>
                        {DEAL_STAGES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{amt ?? "—"}</td>
                    <td>
                      {d.account_id ? (
                        <NameButton
                          onOpen={() =>
                            drawer?.openEntity("accounts", d.account_id!)
                          }
                        >
                          {d.account_name || "account"}
                        </NameButton>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {d.campaign_id ? (
                        <NameButton
                          onOpen={() =>
                            drawer?.openEntity("campaigns", d.campaign_id!)
                          }
                        >
                          {d.campaign_name || "campaign"}
                        </NameButton>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{dealLeadSourceLabel(d.lead_source) || "—"}</td>
                    <td>
                      {d.close_date
                        ? new Date(d.close_date).toLocaleDateString()
                        : "—"}
                    </td>
                    <td>
                      {d.updated_at
                        ? new Date(d.updated_at).toLocaleDateString()
                        : "—"}
                    </td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Open"
                        onPrimary={() => openDeal(d.id)}
                      />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
      ) : (
      <div className="tb-board">
        {columns.map((col) => {
          const items = byCol[col.key] || [];
          return (
            <section key={col.key} className="tb-col">
              <div className="tb-colhead">
                <span
                  className="tb-stripe"
                  style={{ background: col.color }}
                />
                <h2>{col.label}</h2>
                <span className="tb-count">{items.length}</span>
              </div>
              <div className="tb-cards">
                {items.length === 0 ? (
                  <div className="tb-empty">Nothing here</div>
                ) : (
                  items.map((d) => {
                    const amt = formatAmount(d);
                    return (
                      <article
                        key={d.id}
                        className="tb-card"
                        style={
                          {
                            "--tb-barc": domainColor(d.domain),
                            opacity: movingId === d.id ? 0.55 : 1,
                          } as CSSProperties
                        }
                      >
                        <button
                          type="button"
                          className="tb-tname"
                          onClick={() => drawer?.openEntity("deals", d.id)}
                        >
                          {d.name}
                        </button>
                        <div className="tb-cfoot">
                          {d.account_id ? (
                            <span
                              className="entity-chip entity-chip-open"
                              role="button"
                              tabIndex={0}
                              title="Open account"
                              onClick={(e) => {
                                e.stopPropagation();
                                drawer?.openEntity("accounts", d.account_id!);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  drawer?.openEntity("accounts", d.account_id!);
                                }
                              }}
                            >
                              <span className="etype">account</span>
                              <span>{d.account_name || "account"}</span>
                            </span>
                          ) : null}
                          {amt ? <span className="tb-route">{amt}</span> : null}
                        </div>
                        {d.campaign_id ? (
                          <div style={{ marginTop: 4 }}>
                            <span
                              className="entity-chip entity-chip-open"
                              role="button"
                              tabIndex={0}
                              title="Open campaign"
                              onClick={(e) => {
                                e.stopPropagation();
                                drawer?.openEntity("campaigns", d.campaign_id!);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  drawer?.openEntity("campaigns", d.campaign_id!);
                                }
                              }}
                            >
                              <span className="etype">campaign</span>
                              <span>{d.campaign_name || "campaign"}</span>
                            </span>
                          </div>
                        ) : null}
                        <div
                          className="tb-fld"
                          style={{ marginTop: 8, width: "100%" }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <select
                            aria-label={`Stage for ${d.name}`}
                            value={d.stage || ""}
                            disabled={movingId === d.id}
                            onChange={(e) =>
                              void moveStage(d, e.target.value)
                            }
                          >
                            <option value="" disabled>
                              Set stage…
                            </option>
                            {DEAL_STAGES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>
      )}

      {createOpen ? (
        <EntityCreateModal
          table="deals"
          open
          defaults={createDefaults}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
