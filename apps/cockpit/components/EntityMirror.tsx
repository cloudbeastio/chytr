"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { DomainFilter } from "@/components/DomainFilter";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityCreateModal } from "@/components/entity/EntityCreateModal";
import { IcpRefList } from "@/components/IcpRef";
import {
  QuickCreateModals,
  type QuickCreateMode,
  type QuickCreateRelated,
} from "@/components/QuickCreate";
import { RelatedWorkFooter } from "@/components/RelatedWorkFooter";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions, type RowActionItem } from "@/components/ui/RowActions";
import { AddToCampaignModal } from "@/components/CampaignMemberAdd";
import { apiGet, apiSend } from "@/lib/api/client";
import { normalizeEntityTable, type EntityTable } from "@/lib/cbmainOps";
import type { Domain } from "@/lib/domain";
import { filterByDomainWall, normDomain } from "@/lib/domain";
import {
  relatedWorkHasItems,
  relatedWorkKey,
  singularLinkType,
  type RelatedWork,
} from "@/lib/relatedWork";

/** Debounce for the list quick-search — short enough to feel live, long
 * enough to avoid a request per keystroke against the DB-direct path. */
const SEARCH_DEBOUNCE_MS = 250;

export type MirrorItem = {
  id: string;
  name?: string;
  title?: string;
  full_name?: string;
  email?: string;
  kind?: "account" | "contact" | string | null;
  status?: string | null;
  run_status?: string | null;
  stage?: string | null;
  member_status?: string | null;
  lifecycle_stage?: string | null;
  classification?: string | null;
  domain?: string | null;
  domain_tag?: string | null;
  updated_at?: string | null;
  week_start?: string | null;
  amount?: number | null;
  amount_cents?: number | null;
  value?: number | null;
  account_id?: string | null;
  account_name?: string | null;
  client_account_id?: string | null;
  client_account_name?: string | null;
  partner_account_id?: string | null;
  partner_account_name?: string | null;
  industry?: string | null;
  campaign_id?: string | null;
  campaign_name?: string | null;
  deal_id?: string | null;
  deal_name?: string | null;
  parent_id?: string | null;
  parent_name?: string | null;
  contact_id?: string | null;
  target_name?: string | null;
  target_type?: string | null;
  company_name_raw?: string | null;
  role_title?: string | null;
  coverage_count?: number | null;
  source?: string | null;
  source_url?: string | null;
  metadata?: Record<string, unknown> | null;
  icp_tier?: string | null;
  fit_score?: number | null;
  icp_slugs?: string[] | null;
};

function itemDomain(item: MirrorItem): string | null {
  return (
    item.domain_tag ||
    item.domain ||
    (item.metadata?.domain as string | undefined) ||
    null
  );
}

function withDomain(items: MirrorItem[]): Array<MirrorItem & { domain: string | null }> {
  return items.map((i) => ({ ...i, domain: itemDomain(i) }));
}

function itemLabel(item: MirrorItem): string {
  if (item.company_name_raw && item.role_title) {
    return `${item.company_name_raw} — ${item.role_title}`;
  }
  if (item.company_name_raw) return item.company_name_raw;
  return (
    item.name ||
    item.full_name ||
    item.title ||
    item.target_name ||
    item.week_start ||
    item.id
  );
}

function itemStatus(item: MirrorItem): string {
  return (
    item.status ||
    item.run_status ||
    item.stage ||
    item.member_status ||
    item.lifecycle_stage ||
    "—"
  );
}

function itemUpdated(item: MirrorItem): string {
  return item.updated_at
    ? new Date(item.updated_at).toLocaleDateString()
    : "—";
}

function itemAmount(item: MirrorItem): string {
  const amount =
    item.amount ??
    item.value ??
    (item.amount_cents != null ? item.amount_cents / 100 : null);
  return amount != null ? `$${amount}` : "—";
}

function prospectCompanyRole(item: MirrorItem): string {
  if (item.company_name_raw && item.role_title) {
    return `${item.company_name_raw} — ${item.role_title}`;
  }
  return (
    item.company_name_raw ||
    item.role_title ||
    item.domain ||
    item.email ||
    "—"
  );
}

const WORK_COL: DataTableColumn = { key: "work", label: "Work" };
const ACTIONS_COL: DataTableColumn = { key: "actions", label: "" };

function columnsFor(kind: Kind, secKey: string): DataTableColumn[] {
  switch (kind) {
    case "accounts":
      return [
        { key: "name", label: "Name" },
        { key: "domain", label: "Domain" },
        { key: "status", label: "Status" },
        { key: "industry", label: "Industry" },
        { key: "icp_tier", label: "ICP Tier" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "contacts":
      return [
        { key: "name", label: "Name" },
        { key: "email", label: "Email" },
        { key: "status", label: "Status" },
        { key: "account", label: "Account" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "territories":
      return [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
        { key: "coverage", label: "Coverage" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "campaigns":
      return [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
        { key: "icp", label: "ICP" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "pipeline":
      if (secKey === "prospects") {
        return [
          { key: "name", label: "Name" },
          { key: "kind", label: "Kind" },
          { key: "company", label: "Company/role" },
          { key: "status", label: "Status" },
          WORK_COL,
          ACTIONS_COL,
        ];
      }
      if (secKey === "intake") {
        return [
          { key: "name", label: "Name" },
          { key: "status", label: "Status" },
          { key: "source", label: "Source" },
          WORK_COL,
          ACTIONS_COL,
        ];
      }
      return [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
        { key: "campaign", label: "Campaign" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "sales":
      return [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
        { key: "amount", label: "Amount" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    case "projects":
      return [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
        { key: "classification", label: "Classification" },
        { key: "updated", label: "Updated" },
        WORK_COL,
        ACTIONS_COL,
      ];
    default: {
      const _never: never = kind;
      return _never;
    }
  }
}

function renderCell(
  key: string,
  item: MirrorItem,
  openRelated: (table: string, id: string) => void,
): ReactNode {
  switch (key) {
    case "domain":
      return item.domain || "—";
    case "status":
      return itemStatus(item);
    case "industry":
      return item.industry || "—";
    case "email":
      return item.email || "—";
    case "account":
      return item.account_id ? (
        <NameButton onOpen={() => openRelated("accounts", item.account_id!)}>
          {item.account_name || "account"}
        </NameButton>
      ) : (
        "—"
      );
    case "campaign":
      return item.campaign_id ? (
        <NameButton onOpen={() => openRelated("campaigns", item.campaign_id!)}>
          {item.campaign_name || "campaign"}
        </NameButton>
      ) : (
        "—"
      );
    case "coverage":
      return item.coverage_count != null ? String(item.coverage_count) : "—";
    case "kind":
      return item.kind || "—";
    case "company":
      return prospectCompanyRole(item);
    case "source":
      return item.source || "—";
    case "updated":
      return itemUpdated(item);
    case "amount":
      return itemAmount(item);
    case "classification":
      return item.classification || "—";
    case "icp_tier":
      return item.icp_tier ? (
        <span className={`chip chip-tier-${item.icp_tier.toLowerCase()}`}>
          {item.icp_tier}
        </span>
      ) : (
        "—"
      );
    case "icp":
      // T####### §2 — the campaign ICP column was a plain slug list, so the
      // profile it names was unreachable from the campaign list. IcpRef
      // resolves each slug to its profile and degrades to the bare slug when
      // the list carries no match (a retired version), never to a guess.
      return <IcpRefList slugs={item.icp_slugs ?? []} />;
    default:
      return "—";
  }
}

type SectionConfig = {
  key: string;
  label: string;
  pick: (d: Record<string, unknown>) => MirrorItem[];
  relatedType?: string | ((item: MirrorItem) => string);
  hideQuickCreate?: boolean;
  emptyCopy?: string;
  /** Cockpit CRUD table this section's "+ New" button creates into (W3-A).
   * Omitted where the section isn't a direct entity table (e.g.
   * campaign_members/sdr_prospects — out of scope for create). */
  createTable?: EntityTable;
};

type KindConfig = {
  title: string;
  api: string;
  relatedType: string;
  pick: (data: Record<string, unknown>) => MirrorItem[];
  sections?: SectionConfig[];
  /** Default createTable for kinds with no explicit `sections` (single-section). */
  createTable?: EntityTable;
  /**
   * This surface's API hides finished/archived records by default and honours
   * `?include_inactive=1` to bring them back — render the toggle (the operator,
   * 2026-08-10). Set only for `projects` today; the label names what the
   * surface actually hides, since "inactive" means a different status per kind.
   */
  inactiveToggleLabel?: string;
  /**
   * Show a top-of-list quick-search. When set, the input sends `?q=` to the
   * list API, which queries the base table directly — not the capped
   * `cockpit_data` cache (the operator, 2026-08-10).
   */
  searchPlaceholder?: string;
};

type Kind =
  | "campaigns"
  | "sales"
  | "projects"
  | "accounts"
  | "contacts"
  | "territories"
  | "pipeline";

/**
 * The cb-main table each mirror kind lists — what a `?rel=` link must name as
 * its target for this board to honour it (T####### §4.2). `pipeline` is a
 * cross-type funnel view rather than one type's list, so it is deliberately
 * un-filterable: `useRelFilter("")` can never match a relation's target.
 */
const MIRROR_REL_TABLE: Record<Kind, string> = {
  campaigns: "campaigns",
  sales: "deals",
  projects: "projects",
  accounts: "accounts",
  contacts: "contacts",
  territories: "territories",
  pipeline: "",
};

const CONFIG: Record<Kind, KindConfig> = {
  campaigns: {
    title: "Campaigns",
    api: "/cockpit/api/campaigns",
    relatedType: "campaign",
    pick: (d) => (d.campaigns as MirrorItem[]) || [],
    createTable: "campaigns",
    searchPlaceholder: "Search campaigns…",
  },
  sales: {
    title: "Deals",
    api: "/cockpit/api/sales",
    relatedType: "deal",
    pick: (d) => (d.deals as MirrorItem[]) || [],
    createTable: "deals",
    searchPlaceholder: "Search deals…",
  },
  projects: {
    title: "Projects",
    api: "/cockpit/api/projects",
    relatedType: "project",
    pick: (d) => (d.projects as MirrorItem[]) || [],
    createTable: "projects",
    inactiveToggleLabel: "Show cancelled",
    searchPlaceholder: "Search projects…",
  },
  accounts: {
    title: "Accounts",
    api: "/cockpit/api/accounts",
    relatedType: "account",
    pick: (d) => (d.accounts as MirrorItem[]) || [],
    createTable: "accounts",
    searchPlaceholder: "Search accounts…",
  },
  contacts: {
    title: "Contacts",
    api: "/cockpit/api/contacts",
    relatedType: "contact",
    pick: (d) => (d.contacts as MirrorItem[]) || [],
    createTable: "contacts",
    searchPlaceholder: "Search contacts…",
  },
  territories: {
    title: "Territories",
    api: "/cockpit/api/territories",
    relatedType: "territory",
    pick: (d) => (d.items as MirrorItem[]) || [],
    createTable: "territories",
  },
  pipeline: {
    title: "Pipeline",
    api: "/cockpit/api/pipeline",
    relatedType: "campaign_member",
    pick: (d) => (d.members as MirrorItem[]) || [],
    sections: [
      {
        key: "members",
        label: "Members",
        pick: (d) => (d.members as MirrorItem[]) || [],
        relatedType: "campaign_member",
      },
      {
        key: "prospects",
        label: "Prospects",
        pick: (d) => (d.prospects as MirrorItem[]) || [],
        relatedType: (item) =>
          item.kind === "account" ? "account" : "contact",
      },
      {
        key: "intake",
        label: "Intake",
        pick: (d) => (d.intake as MirrorItem[]) || [],
        relatedType: "sdr_prospect",
        hideQuickCreate: true,
        emptyCopy: "No intake rows.",
      },
    ],
  },
};

type ResolvedSection = {
  key: string;
  label: string;
  items: Array<MirrorItem & { domain: string | null }>;
  relatedType?: string | ((item: MirrorItem) => string);
  hideQuickCreate?: boolean;
  emptyCopy?: string;
  createTable?: EntityTable;
};

function resolveRelatedType(
  cfg: KindConfig,
  sec: Pick<ResolvedSection, "relatedType">,
  item: MirrorItem,
): string {
  if (sec.relatedType) {
    return typeof sec.relatedType === "function"
      ? sec.relatedType(item)
      : sec.relatedType;
  }
  return cfg.relatedType;
}

type CreateTarget = {
  mode: Exclude<QuickCreateMode, null>;
  related: QuickCreateRelated;
  domain: Domain;
};

export function EntityMirror({
  kind,
  userId,
}: {
  kind: Kind;
  userId: string;
}) {
  const cfg = CONFIG[kind];
  const drawer = useEntityDrawerOptional();
  const [domain, setDomain] = useState<"all" | Domain>("all");
  // ICP tier filter (Accounts board) and linked-ICP filter (Campaigns board) —
  // T####### Phase 2 item 9. Client-side over the already-fetched page (same
  // scope as the domain filter above), since both fields are small enums.
  const [tierFilter, setTierFilter] = useState<"all" | "A" | "B" | "C" | "DQ">(
    "all",
  );
  const [icpFilter, setIcpFilter] = useState<string>("all");
  const [raw, setRaw] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState<CreateTarget | null>(null);
  const [createEntityTable, setCreateEntityTable] = useState<EntityTable | null>(null);
  // T####### — Contacts row "Add to campaign".
  const [addToCampaign, setAddToCampaign] = useState<
    { id: string; name: string } | null
  >(null);
  const [workByKey, setWorkByKey] = useState<Record<string, RelatedWork>>({});
  // Off by default: the surface shows live work. Turning it on is how a
  // soft-deleted project is reached at all — its Undo lives in the drawer, and
  // the drawer opens from this list.
  const [showInactive, setShowInactive] = useState(false);
  // Typed value vs committed needle: the input updates immediately; `q` is what
  // the list API sees (debounced) so a mid-word keystroke does not thrash the
  // DB-direct search path.
  const [searchInput, setSearchInput] = useState("");
  const [q, setQ] = useState("");
  const [tabKey, setTabKey] = useState(
    () => CONFIG[kind].sections?.[0]?.key ?? "items",
  );

  useEffect(() => {
    if (!cfg.searchPlaceholder) return;
    const t = window.setTimeout(() => {
      setQ(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [searchInput, cfg.searchPlaceholder]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (cfg.inactiveToggleLabel && showInactive) {
        params.set("include_inactive", "1");
      }
      if (cfg.searchPlaceholder && q) {
        params.set("q", q);
      }
      const qs = params.toString();
      const url = qs ? `${cfg.api}?${qs}` : cfg.api;
      const data = await apiGet<Record<string, unknown>>(url);
      setRaw(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [cfg.api, cfg.inactiveToggleLabel, cfg.searchPlaceholder, showInactive, q]);

  useEffect(() => {
    void load();
  }, [load]);

  const searching = Boolean(cfg.searchPlaceholder && q);

  // T####### §4.2 — a "View all" from a RelatedPanel lands here with
  // `?rel=<host>:<id>:<edge>`; `relFilter.filterRows` narrows the board to
  // exactly the rows that panel showed.
  const relFilter = useRelFilter(MIRROR_REL_TABLE[kind]);
  const { filterRows: relFilterRows } = relFilter;

  const sections = useMemo((): ResolvedSection[] => {
    const resolved: ResolvedSection[] = cfg.sections
      ? cfg.sections.map((s) => ({
          ...s,
          items: relFilterRows(
            filterByDomainWall(withDomain(s.pick(raw)), domain),
            (i) => i.id,
          ),
          emptyCopy: searching
            ? `No ${s.label.toLowerCase()} match “${q}”.`
            : s.emptyCopy,
        }))
      : [
          {
            key: "items",
            label: cfg.title,
            items: relFilterRows(
              filterByDomainWall(withDomain(cfg.pick(raw)), domain),
              (i) => i.id,
            )
              .filter((i) =>
                kind === "accounts" && tierFilter !== "all"
                  ? i.icp_tier === tierFilter
                  : true,
              )
              .filter((i) =>
                kind === "campaigns" && icpFilter !== "all"
                  ? (i.icp_slugs ?? []).includes(icpFilter)
                  : true,
              ),
            emptyCopy: searching
              ? `No ${cfg.title.toLowerCase()} match “${q}”.`
              : kind === "territories"
                ? "No territories mapped yet — run map-territory."
                : undefined,
            createTable: cfg.createTable,
          },
        ];
    // Under search, drop empty secondary sections so a multi-section kind
    // does not shout "No rows" next to a real hit list in another section.
    if (searching && cfg.sections) {
      const withHits = resolved.filter((s) => s.items.length > 0);
      return withHits.length ? withHits : resolved.slice(0, 1);
    }
    return resolved;
  }, [cfg, raw, domain, kind, searching, q, tierFilter, icpFilter, relFilterRows]);

  // Distinct ICP slugs seen across the (unfiltered-by-icp) campaigns page —
  // the filter dropdown's option list.
  const icpOptions = useMemo(() => {
    if (kind !== "campaigns") return [];
    const items = withDomain(cfg.pick(raw));
    const slugs = new Set<string>();
    for (const i of items) {
      for (const s of i.icp_slugs ?? []) slugs.add(s);
    }
    return Array.from(slugs).sort();
  }, [cfg, raw, kind]);

  useEffect(() => {
    if (!sections.some((s) => s.key === tabKey)) {
      setTabKey(sections[0]?.key ?? "items");
    }
  }, [sections, tabKey]);

  useEffect(() => {
    const refs: Array<{ type: string; id: string }> = [];
    const seen = new Set<string>();
    for (const sec of sections) {
      for (const item of sec.items) {
        const relatedType = resolveRelatedType(cfg, sec, item);
        const key = relatedWorkKey(singularLinkType(relatedType), item.id);
        if (seen.has(key)) continue;
        seen.add(key);
        refs.push({ type: relatedType, id: item.id });
      }
    }
    if (!refs.length) {
      setWorkByKey({});
      return;
    }
    let cancelled = false;
    void apiSend<{ work: Record<string, RelatedWork> }>(
      "/cockpit/api/related-work",
      "POST",
      { refs: refs.slice(0, 200) },
    )
      .then((res) => {
        if (!cancelled) setWorkByKey(res.work || {});
      })
      .catch((e) => {
        console.error("EntityMirror.related-work", e);
        if (!cancelled) setWorkByKey({});
      });
    return () => {
      cancelled = true;
    };
  }, [sections, cfg]);

  const shownCount = useMemo(
    () => sections.reduce((n, s) => n + s.items.length, 0),
    [sections],
  );

  const activeSec = useMemo(
    () => sections.find((s) => s.key === tabKey) ?? sections[0],
    [sections, tabKey],
  );

  const tabbed = sections.length > 1;
  const columns = columnsFor(kind, activeSec?.key ?? "items");

  function openCreate(
    mode: Exclude<QuickCreateMode, null>,
    item: MirrorItem,
    relatedType: string,
  ) {
    const label = itemLabel(item);
    setCreate({
      mode,
      related: { type: relatedType, id: item.id, label },
      domain: normDomain(item.domain) || "shared",
    });
  }

  function openRow(relatedType: string, id: string) {
    drawer?.openEntity(relatedType, id);
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>{cfg.title}</h1>
          <p>New task / comment on a card links into that record.</p>
          {/*
            Completeness line. A surface that silently truncates is worse than
            one with a visible cap (rollout 7c-0a) — so when the API reports a
            `total`, say how many of it are on screen and why the two differ.
            Only the projects route reports one today; every other surface is
            unchanged.
          */}
          {searching ? (
            <p className="mirror-count">
              {shownCount} match{shownCount === 1 ? "" : "es"} for “{q}”
              {domain !== "all" ? " — narrowed by the domain filter" : ""}
              {typeof raw.limit === "number" &&
              shownCount >= (raw.limit as number)
                ? ` — top ${raw.limit as number}; keep typing to narrow`
                : ""}
            </p>
          ) : typeof raw.total === "number" ? (
            <p className="mirror-count">
              Showing {shownCount} of {raw.total as number}
              {shownCount !== (raw.total as number) && domain !== "all"
                ? " — narrowed by the domain filter"
                : ""}
              {typeof raw.returned === "number" &&
              (raw.returned as number) < (raw.total as number)
                ? ` — server returned ${raw.returned as number} (paged)`
                : ""}
              {/* Same rule as the cap above: never hide rows silently. Say how
                  many the status filter removed and how to see them. */}
              {typeof raw.hidden_inactive === "number" &&
              (raw.hidden_inactive as number) > 0
                ? ` — ${raw.hidden_inactive as number} cancelled/archived hidden`
                : ""}
            </p>
          ) : null}
        </div>
        <div className="mirror-controls">
          {cfg.searchPlaceholder ? (
            <label className="mirror-search">
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={cfg.searchPlaceholder}
                aria-label={`Search ${cfg.title}`}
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
          ) : null}
          {cfg.inactiveToggleLabel ? (
            <label className="mirror-toggle">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
              {cfg.inactiveToggleLabel}
            </label>
          ) : null}
          {kind === "accounts" ? (
            <select
              aria-label="Filter by ICP tier"
              className="btn"
              value={tierFilter}
              onChange={(e) =>
                setTierFilter(e.target.value as typeof tierFilter)
              }
            >
              <option value="all">All tiers</option>
              <option value="A">Tier A</option>
              <option value="B">Tier B</option>
              <option value="C">Tier C</option>
              <option value="DQ">Disqualified</option>
            </select>
          ) : null}
          {kind === "campaigns" && icpOptions.length > 0 ? (
            <select
              aria-label="Filter by ICP"
              className="btn"
              value={icpFilter}
              onChange={(e) => setIcpFilter(e.target.value)}
            >
              <option value="all">All ICPs</option>
              {icpOptions.map((slug) => (
                <option key={slug} value={slug}>
                  {slug}
                </option>
              ))}
            </select>
          ) : null}
          <DomainFilter value={domain} onChange={setDomain} />
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner state={relFilter} shown={shownCount} noun={cfg.title} />

      {activeSec?.createTable ? (
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            margin: "0 0 0.75rem",
          }}
        >
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCreateEntityTable(activeSec.createTable!)}
          >
            + New
          </button>
        </div>
      ) : null}

      {tabbed ? (
        <div
          className="type-tabs"
          role="tablist"
          aria-label={`${cfg.title} lists`}
        >
          {sections.map((sec) => (
            <button
              key={sec.key}
              type="button"
              role="tab"
              aria-selected={sec.key === tabKey}
              className={sec.key === tabKey ? "active" : undefined}
              onClick={() => setTabKey(sec.key)}
            >
              {sec.label}
              <span className="tab-count">{sec.items.length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {activeSec ? (
        <DataTable
          columns={columns}
          empty={activeSec.emptyCopy ?? "No rows in this filter."}
        >
          {activeSec.items.length === 0
            ? undefined
            : activeSec.items.map((item) => {
                const relatedType = resolveRelatedType(cfg, activeSec, item);
                const key = `${relatedType}:${item.id}`;
                const label = itemLabel(item);
                const canOpen = Boolean(
                  drawer && normalizeEntityTable(relatedType),
                );
                const work =
                  workByKey[
                    relatedWorkKey(singularLinkType(relatedType), item.id)
                  ];
                const more: RowActionItem[] = [
                  ...(kind === "contacts" && relatedType === "contact"
                    ? [
                        {
                          label: "Add to campaign",
                          onClick: () =>
                            setAddToCampaign({ id: item.id, name: label }),
                        },
                      ]
                    : []),
                  ...(activeSec.hideQuickCreate
                    ? []
                    : [
                        {
                          label: "New task",
                          onClick: () => openCreate("task", item, relatedType),
                        },
                        {
                          label: "New comment",
                          onClick: () =>
                            openCreate("comment", item, relatedType),
                        },
                      ]),
                ];
                const open = () => {
                  if (canOpen) openRow(relatedType, item.id);
                };
                return (
                  <tr
                    key={key}
                    className="row-clickable"
                    onClick={open}
                  >
                    {columns.map((col) => {
                      if (col.key === "name") {
                        return (
                          <td key={col.key}>
                            <NameButton
                              onOpen={open}
                              record={canOpen ? { table: relatedType, id: item.id } : undefined}
                            >
                              {label}
                            </NameButton>
                          </td>
                        );
                      }
                      if (col.key === "work") {
                        return (
                          <td
                            key={col.key}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {relatedWorkHasItems(work) ? (
                              <RelatedWorkFooter work={work} compact />
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      }
                      if (col.key === "actions") {
                        return (
                          <td key={col.key} className="td-actions">
                            {canOpen || more.length > 0 ? (
                              <RowActions
                                primaryLabel="Open"
                                onPrimary={open}
                                more={more}
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      }
                      return (
                        <td
                          key={col.key}
                          onClick={
                            col.key === "account" || col.key === "campaign"
                              ? (e) => e.stopPropagation()
                              : undefined
                          }
                        >
                          {renderCell(col.key, item, (table, id) =>
                            drawer?.openEntity(table, id),
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
        </DataTable>
      ) : null}

      <QuickCreateModals
        userId={userId}
        mode={create?.mode ?? null}
        related={create?.related}
        defaultDomain={create?.domain ?? "shared"}
        onClose={() => {
          setCreate(null);
          void load();
        }}
      />

      {addToCampaign ? (
        <AddToCampaignModal
          contactId={addToCampaign.id}
          contactName={addToCampaign.name}
          open
          onClose={() => setAddToCampaign(null)}
        />
      ) : null}

      {createEntityTable ? (
        <EntityCreateModal
          table={createEntityTable}
          open={Boolean(createEntityTable)}
          onClose={() => setCreateEntityTable(null)}
          onCreated={() => {
            setCreateEntityTable(null);
            void load();
          }}
        />
      ) : null}
    </>
  );
}
