"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CampaignProductsPanel } from "@/components/CampaignProductsPanel";
import {
  CampaignAddContactsSection,
  ContactAddToCampaignButton,
} from "@/components/CampaignMemberAdd";
import { CasesPanel } from "@/components/CasesPanel";
import { ContactIdentitiesPanel } from "@/components/ContactIdentitiesPanel";
import { DealLineItemsPanel } from "@/components/DealLineItemsPanel";
import { EntityMergePanel } from "@/components/EntityMergePanel";
import {
  EntityRelatedLists,
  RELATED_LIST_HOSTS,
  type RelatedListHost,
} from "@/components/EntityRelatedLists";
import { ClientProjectPanels } from "@/components/desk/ClientProjectPanels";
import { RoleDeskPanels } from "@/components/desk/RoleDeskPanels";
import { ProjectPanels } from "@/components/ProjectPanels";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import { deskDrawerPanelChoice } from "@/lib/desk/panelChoice";
import { DeskDrawerA } from "@/components/desk/drawerA/DeskDrawerA";
import { EntityDbEditForm } from "@/components/entity/EntityDbEditForm";
import { IcpRef } from "@/components/IcpRef";
import { Modal } from "@/components/Modal";
import {
  QuickCreateModals,
  type QuickCreateMode,
} from "@/components/QuickCreate";
import { EntityLookupPills } from "@/components/EntityLookupPills";
import { RelatedChips } from "@/components/RelatedChips";
import { RelatedPanel } from "@/components/RelatedPanel";
import { RelatedWorkFooter } from "@/components/RelatedWorkFooter";
import { OpsRecordDrawer } from "@/components/OpsRecordDrawer";
import { TaskDrawer } from "@/components/TaskDrawer";
import { WorkItemDetail } from "@/components/WorkItemDetail";
import {
  DrawerRefreshButton,
  DrawerRefreshTickContext,
  useDrawerRefresh,
} from "@/components/ui/DrawerRefresh";
import { apiGet, apiSend } from "@/lib/api/client";
import { isCrudTable } from "@/lib/api/entityWrite";
import {
  normalizeEntityTable,
  wikiUrl,
  type EntityRecord,
  type EntityTable,
} from "@/lib/cbmainOps";
import { deepLinkParamValue, parseDeepLinkParam, stripEntityPrefix } from "@/lib/deepLink";
import {
  recordRecent,
  relabelPinnedItem,
  relabelRecentItem,
} from "@/components/navItemsStore";
import { DrawerRecentLabelContext } from "@/components/drawerRecentLabel";
import { DrawerPinButton } from "@/components/DrawerPinButton";
import { GooseBar } from "@/components/goose/GooseBar";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { GooseRecordItem } from "@/components/goose/GooseRecordItem";
import { useGooseFlag } from "@/components/goose/useGooseFlags";
import type { GooseContextRef, GooseEntryMode, OpenEntityOpts } from "@/lib/goose/contracts";
import {
  isPlaceholderNavLabel,
  recordHref as navRecordHref,
  tableNoun,
} from "@/lib/navPrefs";
import { LOOKUP_HELPER_FIELDS } from "@/lib/entityLookups";
import { relationsFor, relationTables } from "@/lib/relationRegistry";
import { isEntityMergeTable } from "@/lib/entityMergeMint";
import { looksLikeShortId } from "@/lib/shortId";
import { relationshipLabel } from "@/lib/recordUpdateFields";
import { newsletterOptOutText } from "@/lib/newsletterList";
import { NewsletterListSection } from "@/components/NewsletterListSection";

/** Non-entity drawer targets — the drawer treats {table, id} generically and
 * these tables opt out of the entity CRUD flow (no fetch of
 * /cockpit/api/entities/..., no edit/archive/new-task/wiki chrome). Added when
 * work items / tasks got a drawer view — same stack so they can push a linked
 * account/contact/deal onto the drawer via openEntity(). */
const NON_ENTITY_TABLES = new Set([
  "work_items",
  "tasks",
  "activities",
  "agent_runtimes",
  "ops_jobs",
  "skills",
  "api_keys",
  "permission_sets",
  "workflows",
  "ops_queues",
  "heartbeat_ticks",
  "agent_sessions",
  "pull_requests",
  "calendar_events",
  "marketing_assets",
  "decisions",
  "products",
  "cases",
  // T####### — deep-linkable, but neither a CRUD entity table nor previously
  // wired to any drawer body at all (approvals had no detail view; comments
  // only a status-set PATCH). See OpsRecordDrawer's ApprovalBody/CommentBody.
  "approvals",
  "comments",
  "charters",
  "metric_catalog",
  // T####### (G7) — outcomes had no drawer at all, so every reference to one
  // (the Case body, an account's Related block) could only be plain text.
  "engagement_outcomes",
]);

/** Tables the relation registry knows an edge for (T#######) — the hosts that
 * get a `RelatedPanel`. A table with no registered edge would render an empty
 * panel, which says nothing and costs a round trip. */
const RELATION_TABLES: ReadonlySet<string> = new Set(relationTables());

/** Of those, the ones whose panel already carries an Activities section — the
 * only hosts whose legacy "Recent activity" stack is a duplicate. A host the
 * registry has no activity edge for keeps its own list. */
const RELATION_ACTIVITY_TABLES: ReadonlySet<string> = new Set(
  relationTables().filter((t) =>
    relationsFor(t).some((r) => r.target === "activities"),
  ),
);

/** `goose` (T#######, design §7.3 / §7.8): how the drawer's Goose bar starts
 * for this entry — set by `openEntity(table, id, { goose })`, kept only while
 * the entry is on top, and consumed once by the bar. */
type DrawerEntry = { table: string; id: string; goose?: GooseEntryMode };

type EntityDrawerCtx = {
  openEntity: (
    table: string,
    id: string,
    /** `{ replace?: boolean; goose?: GooseEntryMode }` */
    opts?: OpenEntityOpts,
  ) => void;
  close: () => void;
  back: () => void;
  depth: number;
};

const Ctx = createContext<EntityDrawerCtx | null>(null);

/** What the drawer itself needs, for `EntityDrawerOutlet`. */
type DrawerOutletState = {
  userId: string;
  target: DrawerEntry | null;
  depth: number;
  close: () => void;
  back: () => void;
};
const OutletCtx = createContext<DrawerOutletState | null>(null);

export function useEntityDrawer(): EntityDrawerCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error("useEntityDrawer requires EntityDrawerProvider");
  }
  return ctx;
}

/** Optional — no-op when provider missing (safe for isolated stories). */
export function useEntityDrawerOptional(): EntityDrawerCtx | null {
  return useContext(Ctx);
}

/** Normalizes a raw table token exactly as `openEntity` does — shared so the
 * URL-driven open path (deep link / back-forward) resolves a target the same
 * way an in-app click would. */
function resolveDrawerTable(table: string): string | null {
  return NON_ENTITY_TABLES.has(table) ? table : normalizeEntityTable(table);
}

/**
 * Can this table actually open in the drawer? (T#######)
 *
 * `EntityRef` asks before rendering a link, so a reference to a type with no
 * drawer body degrades to plain text instead of becoming a link that opens
 * nothing — a dead end of a new kind, which is the opposite of the point.
 */
export function canOpenEntityTable(table: string): boolean {
  return resolveDrawerTable(table) !== null;
}

export function EntityDrawerProvider({
  userId,
  children,
  outlet = "inline",
}: {
  userId: string;
  children: React.ReactNode;
  /**
   * Where the drawer renders. "inline" (the default) renders it right after
   * `children`, as always. "external" renders nothing here: the caller places
   * `<EntityDrawerOutlet />` itself, so the drawer can sit inside providers
   * that are mounted below this one (the Goose provider, T####### §7.1).
   */
  outlet?: "inline" | "external";
}) {
  const [stack, setStack] = useState<DrawerEntry[]>([]);

  /** Reflects a drawer-state change into the URL — `?open=<table>:<id>`, the
   * canonical deep-link scheme (see `lib/deepLink.ts`). `push` only on the
   * transition that should be Back-button-eligible; every other transition
   * (going deeper in the stack, the drawer's own ← Back, switching target
   * while staying open) replaces the current entry instead, so pasted links
   * always resolve to the record deepest in the URL, but Back always exits
   * to whatever page was open before any drawer opened. */
  const writeUrl = useCallback((entry: DrawerEntry | null, push: boolean) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (entry) {
      url.searchParams.set("open", deepLinkParamValue(entry.table, entry.id));
    } else {
      url.searchParams.delete("open");
    }
    url.searchParams.delete("item");
    const href = `${url.pathname}${url.search}${url.hash}`;
    if (href === `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      return;
    }
    if (push) {
      window.history.pushState({ __drawer: true }, "", href);
    } else {
      window.history.replaceState({ __drawer: true }, "", href);
    }
  }, []);

  const openEntity = useCallback(
    (table: string, rawId: string, opts?: OpenEntityOpts) => {
      // Ref may arrive already `<table>:`-prefixed (T#######) — drawer fetches need the bare id.
      const id = stripEntityPrefix(rawId);
      if (!id) return;
      // Normalize singular/plural so account vs accounts doesn't fork the
      // stack (RelatedChips uses singular; LookupPills / boards use plural).
      const normalized = resolveDrawerTable(table);
      if (!normalized) return;
      const entry: DrawerEntry = opts?.goose
        ? { table: normalized, id, goose: opts.goose }
        : { table: normalized, id };
      setStack((prev) => {
        if (prev.length === 0) {
          writeUrl(entry, true);
          return [entry];
        }
        const top = prev[prev.length - 1];
        if (top.table === entry.table && top.id === entry.id) {
          // Already on top: only a new Chat / Talk request changes anything.
          if (!entry.goose || top.goose === entry.goose) return prev;
          return [...prev.slice(0, -1), entry];
        }
        writeUrl(entry, false);
        if (opts?.replace) {
          return [...prev.slice(0, -1), entry];
        }
        // An entry keeps its Goose entry mode only while it is on top, so
        // going Back to it never re-opens Chat or restarts Talk.
        const below = top.goose ? [...prev.slice(0, -1), { table: top.table, id: top.id }] : prev;
        return [...below, entry];
      });
    },
    [writeUrl],
  );

  const close = useCallback(() => {
    setStack((prev) => {
      if (prev.length === 0) return prev;
      writeUrl(null, false);
      return [];
    });
  }, [writeUrl]);

  const back = useCallback(() => {
    setStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.slice(0, -1);
      writeUrl(next.length === 0 ? null : next[next.length - 1], false);
      return next;
    });
  }, [writeUrl]);

  /** Reconciles drawer state FROM the URL — cold load (a pasted deep link),
   * and browser Back/Forward (`popstate`). Never itself calls `writeUrl`: the
   * URL is already correct in both cases (the browser just navigated to it),
   * so re-writing it here would be a no-op at best and a duplicate-history
   * entry at worst. */
  const applyFromUrl = useCallback(async () => {
    if (typeof window === "undefined") return;
    const search = new URLSearchParams(window.location.search);
    const parsed = parseDeepLinkParam(search);
    if (!parsed) {
      setStack((prev) => (prev.length ? [] : prev));
      return;
    }
    let table = parsed.table;
    let id = parsed.raw;
    if (!table) {
      // Legacy bare-uuid links already default to "tasks" in
      // parseDeepLinkParam; anything else that reaches here with no table is
      // a short-id token (e.g. `T#######`) — resolve it before opening.
      if (!looksLikeShortId(id)) return;
      try {
        const res = await apiGet<{
          match: { entity: string; id: string } | null;
        }>(`/cockpit/api/short-id?q=${encodeURIComponent(id)}`);
        if (!res.match) return;
        table = res.match.entity === "work_item" ? "work_items" : "tasks";
        id = res.match.id;
      } catch {
        return;
      }
    }
    const normalized = resolveDrawerTable(table);
    if (!normalized) return;
    setStack((prev) => {
      const top = prev[prev.length - 1];
      if (top && top.table === normalized && top.id === id) return prev;
      return [{ table: normalized, id }];
    });
  }, []);

  useEffect(() => {
    function onPopState() {
      void applyFromUrl();
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [applyFromUrl]);

  // The provider lives in the (cockpit) layout, so it does not remount on a
  // client-side page change. Re-read the URL whenever the page changes, so a
  // sidebar link to a record on another page (New UI Pinned / Recent,
  // T#######) opens its drawer. usePathname does not opt the layout out of
  // static rendering the way useSearchParams would.
  const pathname = usePathname();
  useEffect(() => {
    void applyFromUrl();
  }, [applyFromUrl, pathname]);

  const depth = stack.length;
  const target = depth > 0 ? stack[depth - 1] : null;

  const value = useMemo(
    () => ({ openEntity, close, back, depth }),
    [openEntity, close, back, depth],
  );
  const outletValue = useMemo(
    () => ({ userId, target, depth, close, back }),
    [userId, target, depth, close, back],
  );

  return (
    <Ctx.Provider value={value}>
      <OutletCtx.Provider value={outletValue}>
        {children}
        {outlet === "external" ? null : <EntityDrawerOutlet />}
      </OutletCtx.Provider>
    </Ctx.Provider>
  );
}

/**
 * The drawer itself. `EntityDrawerProvider` renders it unless it was given
 * `outlet="external"`; then the layout places this once, after the shell and
 * inside the Goose provider. Renders nothing outside a drawer provider.
 */
export function EntityDrawerOutlet() {
  const s = useContext(OutletCtx);
  if (!s) return null;
  return (
    <EntityDrawer
      userId={s.userId}
      target={s.target}
      depth={s.depth}
      onClose={s.close}
      onBack={s.back}
    />
  );
}

/** Table → singular link type for tasks/comments + chips. */
const SINGULAR: Record<EntityTable, string> = {
  contacts: "contact",
  accounts: "account",
  deals: "deal",
  projects: "project",
  campaigns: "campaign",
  territories: "territory",
  campaign_members: "campaign_member",
  sdr_prospects: "sdr_prospect",
  marketing_content_items: "marketing_content_item",
  icp_profiles: "icp_profile",
};

/** Keys never shown in the field list (raw blobs, FK uuids covered by chips, form helpers). */
const HIDDEN_FIELDS = new Set([
  "id",
  "extraction_metadata",
  "agent_state",
  "metadata",
  "coverage",
  "account_id",
  "client_account_id",
  "partner_account_id",
  "parent_id",
  "deal_id",
  "campaign_id",
  "contact_id",
  "end_customer_account_id",
  "bill_to_account_id",
  "referring_partner_account_id",
  "owner_user_id",
  "team_id",
  "workspace_id",
  "account_slug",
  "deal_slug",
  "client_account_slug",
]);

/** Rendered by the dedicated "ICP Fit" panel below (accounts only,
 * T####### Phase 2 item 9) instead of the generic field dump — same data,
 * a clearer presentation (tier chip, bulleted reasons, intent alongside it). */
const ICP_ACCOUNT_FIELDS = new Set([
  "icp_id",
  "icp_tier",
  "fit_score",
  "fit_reasons",
  "icp_version_scored",
  "fit_scored_at",
  "intent_level",
  "intent_score",
]);

function fieldLabel(key: string): string {
  const label = key.replace(/_/g, " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/;

function fieldValue(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") {
    if (ISO_DATE_RE.test(v)) {
      const d = new Date(v);
      if (!Number.isNaN(d.getTime())) {
        return v.length <= 10 ? d.toLocaleDateString() : d.toLocaleString();
      }
    }
    return v;
  }
  if (Array.isArray(v)) {
    return v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ");
  }
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .filter(([, val]) => val != null && val !== "")
      .map(([k, val]) => `${k}: ${String(val)}`)
      .join(" · ");
  }
  return String(v);
}

function activityLabel(type: string | null): string {
  if (!type) return "activity";
  return type.replace(/^wiki_/, "").replace(/_/g, " ");
}

/** The open drawer's visible title (any body's first heading), or "". */
function drawerHeadingText(): string {
  const h = document.querySelector("aside.drawer h1, aside.drawer h2, aside.drawer h3");
  const text = h?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  return text === "Loading…" ? "" : text;
}

function ProjectDrawerPanels({
  projectId,
  editing,
  work,
  reloadKey,
  projectType,
  taskFirst,
  onSaved,
}: {
  projectId: string;
  editing: boolean;
  work?: EntityRecord["work"];
  reloadKey: number;
  projectType: string | null;
  taskFirst: boolean;
  onSaved: () => void;
}) {
  const choice = deskDrawerPanelChoice(projectType, taskFirst);
  const key = `${projectId}-${reloadKey}`;
  if (choice === "role" && !editing) {
    return (
      <RoleDeskPanels key={key} projectId={projectId} onSaved={onSaved} />
    );
  }
  if (choice === "client") {
    return (
      <ClientProjectPanels
        key={key}
        projectId={projectId}
        editing={editing}
        work={work}
        onSaved={onSaved}
      />
    );
  }
  return (
    <ProjectPanels
      key={key}
      projectId={projectId}
      editing={editing}
      work={work}
      onSaved={onSaved}
    />
  );
}

function EntityDrawer({
  userId,
  target,
  depth,
  onClose,
  onBack,
}: {
  userId: string;
  target: DrawerEntry | null;
  depth: number;
  onClose: () => void;
  onBack: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<EntityRecord | null>(null);
  const [editing, setEditing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [createMode, setCreateMode] = useState<QuickCreateMode>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  // T####### — the URL is kept in lockstep with the drawer stack by
  // EntityDrawerProvider, so `location.href` at click time IS the deep link
  // for whatever is currently on top; no separate href needs building here.
  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 1500);
    } catch {
      // Clipboard access can be blocked (permissions, insecure context) —
      // non-critical, leave the button silently unactioned rather than
      // surfacing an error for a copy convenience.
    }
  }, []);

  /**
   * `silent` (drawer Refresh): keep the current record on screen while the
   * fresh copy loads, so the body — and its open tab — never unmounts.
   */
  const loadEntity = useCallback(async (t: DrawerEntry, silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiGet<EntityRecord>(
        `/cockpit/api/entities/${encodeURIComponent(t.table)}/${encodeURIComponent(t.id)}`,
      );
      setData(res);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!target) {
      setData(null);
      setError(null);
      setEditing(false);
      setCreateMode(null);
      setArchiveOpen(false);
      setArchiveError(null);
      return;
    }
    setEditing(false);
    setArchiveOpen(false);
    setArchiveError(null);
    // Non-entity drawers (work items) fetch inside their own body — skip the
    // /cockpit/api/entities/... call (which would 400 with an unknown table).
    if (NON_ENTITY_TABLES.has(target.table)) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    void loadEntity(target);
  }, [target, reloadKey, loadEntity]);

  useEffect(() => {
    if (!target) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    const appBody = document.querySelector(".app-body");
    if (appBody instanceof HTMLElement) appBody.dataset.scrollLock = "1";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      if (appBody instanceof HTMLElement) delete appBody.dataset.scrollLock;
    };
  }, [target, onClose]);

  // New UI Pinned / Recent (T####### follow-up): every record opened here
  // becomes a recent, and the drawer chrome gets a Pin button. Both are
  // no-ops with the New UI off (the store is disabled).
  const drawerHref =
    target && typeof window !== "undefined"
      ? navRecordHref(
          window.location.pathname,
          deepLinkParamValue(target.table, target.id),
        )
      : null;

  // T#######: the open-time label is the record's noun only ("Task"), never
  // an id. Approvals are skipped here: OpsRecordDrawer logs them under their
  // inbox link (/approvals?approval=…) with their title, so one approval is
  // one Recent entry, not two.
  useEffect(() => {
    if (!target || !drawerHref || target.table === "approvals") return;
    recordRecent({ href: drawerHref, label: tableNoun(target.table) });
    // drawerHref is derived from target; keyed on target alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  // Best label known for this record (pin button reads it too).
  const knownLabelRef = useRef("");
  useEffect(() => {
    knownLabelRef.current = "";
  }, [target]);

  /** Save the record's real name on its Recent / Pinned entry. Placeholders
   * and ids are refused (navPrefs.isPlaceholderNavLabel). */
  const reportLabel = useCallback(
    (label: string) => {
      const l = label.replace(/\s+/g, " ").trim();
      if (!drawerHref || isPlaceholderNavLabel(l, drawerHref)) return;
      knownLabelRef.current = l;
      relabelRecentItem(drawerHref, l);
      relabelPinnedItem(drawerHref, l);
    },
    [drawerHref],
  );

  // Entity records: label from the loaded record itself (projects/desks too —
  // their heading is drawn by the desk body, so the old scrape missed it).
  useEffect(() => {
    if (!target || loading || !data || data.record_id !== target.id) return;
    if (data.name) reportLabel(data.name);
  }, [target, loading, data, reportLabel]);

  // Other non-entity drawers (work items, activities, …) have no loaded record
  // here: read the heading, but keep trying until a real name shows up instead
  // of one shot at 500 ms. Tasks report from TaskDrawer (context) and
  // approvals from OpsRecordDrawer, so both are skipped.
  useEffect(() => {
    if (!target || !drawerHref) return;
    if (!NON_ENTITY_TABLES.has(target.table)) return;
    if (target.table === "tasks" || target.table === "approvals") return;
    let tries = 0;
    const t = window.setInterval(() => {
      tries += 1;
      const text = drawerHeadingText();
      if (text && !isPlaceholderNavLabel(text, drawerHref)) {
        reportLabel(text);
        window.clearInterval(t);
      } else if (tries >= 60) {
        window.clearInterval(t);
      }
    }, 500);
    return () => window.clearInterval(t);
  }, [target, drawerHref, reportLabel]);

  // T#######: refetch the record in place; every self-fetching panel in the
  // body refetches too via DrawerRefreshTickContext (useOnDrawerRefresh).
  const { tick: refreshTick, refreshing, refresh } = useDrawerRefresh({
    onRefresh: () =>
      target && !NON_ENTITY_TABLES.has(target.table)
        ? loadEntity(target, true)
        : undefined,
  });

  const reload = useCallback(() => {
    setReloadKey((k) => k + 1);
    setEditing(false);
  }, []);

  // Goose chat anywhere (T#######, design §7.3 / §7.10). Everything below is
  // off with New UI off: no context means no bar, no flag call, no item.
  const goose = useGooseOptional();
  const gooseOn = Boolean(goose?.enabled);
  const gooseTable = target?.table ?? null;
  const gooseId = target?.id ?? null;
  const gooseLabel =
    !loading && data?.name && data.record_id === gooseId ? data.name : undefined;
  const gooseContext = useMemo<GooseContextRef | null>(
    () =>
      gooseTable && gooseId
        ? { kind: "record", table: gooseTable, id: gooseId, label: gooseLabel }
        : null,
    [gooseTable, gooseId, gooseLabel],
  );
  const gooseFlag = useGooseFlag(gooseTable, gooseId, gooseOn);
  const taskFirst = useTaskFirst();

  if (!target) return null;

  const isWorkItem = target.table === "work_items";
  const isTask = target.table === "tasks";
  // Calendar event cards (FusedCard/MeetingCard) draw their own title/meta —
  // same discipline as TaskDrawer — so the generic drawer header is suppressed.
  const isCalendarEvent = target.table === "calendar_events";
  const isWorkflow = target.table === "workflows";
  const isGoalsRecord = target.table === "charters" || target.table === "metric_catalog";
  const isOpsRecord =
    NON_ENTITY_TABLES.has(target.table) && !isWorkItem && !isTask;
  const wiki = wikiUrl(data?.wiki_path);
  const recordTable = (data?.record_table || target.table) as EntityTable;
  const crudEditable = !isWorkItem && isCrudTable(recordTable);
  // Projects get their own drawer body (rollout 7c-0a): related items + the
  // runtime-binding panel + health, and a field editor scoped to a server-side
  // allow-list rather than the generic `apply_field_write` passthrough — which
  // does not protect `dispatch_mode`/`default_runtime_id`.
  // ProjectPanels owns the project drawer's own related sections, so projects
  // also suppress the generic Related chips / Open work / Recent activity
  // stacks that would otherwise duplicate that content.
  const isProject = recordTable === "projects";
  // T####### — desk drawer Concept A: with task-first on, a desk draws its own
  // header and tabs (like TaskDrawer), so the generic head/fields/stacks stay
  // off. Editing still uses the existing project editor below.
  const deskA = isProject && taskFirst && !editing;
  const usesRelatedLists = RELATED_LIST_HOSTS.has(recordTable);
  // T####### — every other registry host (territories, ICP profiles, marketing
  // content, …) gets the same `RelatedPanel` directly; the four CRM hosts get
  // it through EntityRelatedLists, which adds the create bar around it.
  const usesRelatedPanel =
    !usesRelatedLists && !isProject && RELATION_TABLES.has(String(recordTable));
  const usesTabbedRelated = usesRelatedLists || isProject || usesRelatedPanel;
  const rec = data?.record || {};
  const fieldKeys = Object.keys(rec).filter(
    (k) =>
      !HIDDEN_FIELDS.has(k) &&
      !LOOKUP_HELPER_FIELDS.has(k) &&
      rec[k] != null &&
      rec[k] !== "" &&
      // Slug is used for related-create defaults; keep it out of the field list.
      k !== "slug" &&
      // Shown as one sentence in the banner above the fields (T#######).
      !k.startsWith("newsletter_opt_out") &&
      // `canonical_contact_id` is no longer blanket-hidden (spec C15 — hiding it
      // is what made a two-address person unreadable in the drawer). But on a
      // MASTER it is a self-pointer equal to the row's own id, which would put a
      // meaningless uuid row on all 1743 masters. Show it only when it points at
      // a different row, i.e. when this contact really is a sub; the Identities
      // panel below is the readable presentation in both cases.
      !(k === "canonical_contact_id" && rec[k] === rec.id) &&
      // Accounts render icp_tier/fit_score/fit_reasons/intent via the
      // dedicated "ICP Fit" panel below, not the generic dump.
      !(recordTable === "accounts" && ICP_ACCOUNT_FIELDS.has(k)),
  );
  const icpTier =
    recordTable === "accounts" && typeof rec.icp_tier === "string"
      ? rec.icp_tier
      : null;
  const icpId =
    recordTable === "accounts" && typeof rec.icp_id === "string" && rec.icp_id
      ? rec.icp_id
      : null;
  const related = data?.related || [];
  const activity = data?.activity || [];
  // The panel's History group carries activities for the hosts that have an
  // activity edge; for the rest (territories, marketing content) the legacy
  // list is the only place they appear, so it stays.
  const showRecentActivity =
    activity.length > 0 &&
    !usesRelatedLists &&
    !isProject &&
    !(usesRelatedPanel && RELATION_ACTIVITY_TABLES.has(String(recordTable)));
  const linkType = SINGULAR[recordTable] || String(target.table);
  const hostSlug =
    typeof rec.slug === "string" && rec.slug.trim() ? rec.slug.trim() : null;
  const accountSlug =
    recordTable === "accounts"
      ? hostSlug
      : typeof rec.account_slug === "string" && rec.account_slug.trim()
        ? rec.account_slug.trim()
        : null;
  const dealSlug =
    recordTable === "deals"
      ? hostSlug
      : typeof rec.deal_slug === "string" && rec.deal_slug.trim()
        ? rec.deal_slug.trim()
        : null;

  async function onConfirmArchive() {
    if (!data) return;
    setArchiveBusy(true);
    setArchiveError(null);
    try {
      await apiSend(
        `/cockpit/api/entities/${data.record_table}/${data.record_id}`,
        "DELETE",
      );
      setArchiveOpen(false);
      reload();
    } catch (e) {
      setArchiveError(e instanceof Error ? e.message : String(e));
    } finally {
      setArchiveBusy(false);
    }
  }

  // Header flag: something Goose-side is waiting on this record.
  const gooseHeaderFlag =
    gooseOn && gooseFlag && gooseFlag.failed > 0 ? (
      <span className="goose-chip goose-chip-crit" title="A Goose thread on this record failed">
        Goose failed
      </span>
    ) : gooseOn && gooseFlag && gooseFlag.needs_input > 0 ? (
      <span className="goose-chip goose-chip-warn" title="Goose needs your input on this record">
        Goose needs input
      </span>
    ) : gooseOn && gooseFlag && gooseFlag.stalled > 0 ? (
      <span className="goose-chip goose-chip-warn" title="A Goose thread on this record has stalled">
        Goose stalled
      </span>
    ) : null;

  return (
    <DrawerRecentLabelContext.Provider value={reportLabel}>
      <button
        type="button"
        className="drawer-backdrop open"
        aria-label="Close entity drawer"
        onClick={onClose}
      />
      <aside className="drawer open" aria-hidden="false">
        {/* data-goose-header: the header the expanded Goose sheet stays below
            (§7.3). A task draws its own head inside the body (TaskDrawer), so
            that one carries the attribute instead. */}
        <div className="drawer-head" data-goose-header={gooseOn && !isTask ? "" : undefined}>
          <div className="drawer-chrome">
            {depth > 1 ? (
              <button type="button" className="btn btn-ghost" onClick={onBack}>
                ← Back
              </button>
            ) : (
              <span className="drawer-chrome-spacer" aria-hidden="true" />
            )}
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              {gooseHeaderFlag}
              <DrawerRefreshButton
                refreshing={refreshing || loading}
                disabled={editing}
                onRefresh={(from) => void refresh(from)}
              />
              <DrawerPinButton
                href={drawerHref}
                label={() => {
                  if (knownLabelRef.current) return knownLabelRef.current;
                  const h = drawerHeadingText();
                  return h && drawerHref && !isPlaceholderNavLabel(h, drawerHref)
                    ? h
                    : tableNoun(target.table);
                }}
              />
              <button
                type="button"
                className="btn btn-ghost drawer-copy-link"
                onClick={() => void copyLink()}
                aria-label="Copy link to this record"
                title="Copy link"
              >
                {linkCopied ? "Copied ✓" : "Copy link"}
              </button>
              <button
                type="button"
                className="btn btn-ghost drawer-close"
                onClick={onClose}
                aria-label="Close drawer"
                title="Close"
              >
                ✕
              </button>
            </div>
          </div>
          {isTask || isCalendarEvent || isWorkflow || isGoalsRecord || deskA ? null : (
          <h2>
            {isWorkItem
              ? `Work item · ${target.id.slice(0, 8)}`
              : target.table === "agent_sessions"
                ? `Hook session · ${target.id.slice(0, 16)}`
              : loading
                ? "Loading…"
                : data?.name || target.id}
          </h2>
          )}
          {isTask || isCalendarEvent || isWorkflow || isGoalsRecord || deskA ? null : (
          <div className="drawer-meta">
            {(data?.record_table || target.table) +
              " · " +
              (data?.record_id || target.id)}
            {wiki ? (
              <>
                {" · "}
                <a href={wiki} target="_blank" rel="noreferrer">
                  wiki
                </a>
              </>
            ) : null}
          </div>
          )}
          {!isWorkItem && !isTask && !deskA && data && !loading ? (
            <div className="drawer-toolbar">
              <div className="drawer-toolbar-group">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setCreateMode("task")}
                >
                  New task
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setCreateMode("comment")}
                >
                  Comment
                </button>
                {crudEditable ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setEditing((v) => !v)}
                  >
                    {editing ? "View" : "Edit"}
                  </button>
                ) : null}
              </div>
              {crudEditable ? (
                <div className="drawer-toolbar-group drawer-toolbar-danger">
                  <button
                    type="button"
                    className="btn btn-bad"
                    onClick={() => setArchiveOpen(true)}
                    title="Soft-archive this record (sets its terminal status — see per-table rule)"
                  >
                    Archive
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <DrawerRefreshTickContext.Provider value={refreshTick}>
        <div className="drawer-body">
          {isTask ? (
            <TaskDrawer
              taskId={target.id}
              embedded
              onClose={onClose}
              onChanged={() => {
                // Boards that show this task reload on it (T####### §7.8).
                window.dispatchEvent(
                  new CustomEvent("cockpit:task-changed", { detail: { id: target.id } }),
                );
              }}
            />
          ) : isWorkItem ? (
            <WorkItemDetail id={target.id} />
          ) : isOpsRecord ? (
            // Ops bodies are single-pane (no tabs): a remount is the
            // simplest full refetch for the ~20 record kinds they cover.
            <OpsRecordDrawer
              key={`ops-${refreshTick}`}
              table={target.table}
              id={target.id}
              userId={userId}
            />
          ) : (
            <>
              {error ? <div className="error">{error}</div> : null}
              {loading ? <p className="task-desc">Fetching record…</p> : null}
              {!loading && !error && data ? (
            <>
              {editing && crudEditable ? (
                isProject ? (
                  <ProjectDrawerPanels
                    projectId={data.record_id}
                    reloadKey={reloadKey}
                    projectType={
                      typeof rec.project_type === "string" ? rec.project_type : null
                    }
                    taskFirst={taskFirst}
                    editing
                    onSaved={() => reload()}
                  />
                ) : (
                  <EntityDbEditForm
                    key={`${data.record_id}-${reloadKey}`}
                    entity={data}
                    onSaved={() => reload()}
                  />
                )
              ) : deskA ? (
                <DeskDrawerA
                  key={`desk-a-${data.record_id}-${reloadKey}`}
                  projectId={data.record_id}
                  kind={(() => {
                    const c = deskDrawerPanelChoice(
                      typeof rec.project_type === "string" ? rec.project_type : null,
                      true,
                    );
                    return c === "legacy" ? "shared" : c;
                  })()}
                  onEdit={() => setEditing(true)}
                  onSaved={() => reload()}
                />
              ) : (
                <>
                  {icpTier || icpId ? (
                    <div className="icp-fit-panel">
                      <div className="icp-fit-head">
                        {icpTier ? (
                          <span className={`chip chip-tier-${icpTier.toLowerCase()}`}>
                            {icpTier}
                          </span>
                        ) : null}
                        {/* T####### §2 — the account's ICP profile was shown
                            only as a tier chip; `icp_id` is hidden from the
                            field dump, so the profile itself was unreachable
                            from the account. */}
                        {icpId ? <IcpRef id={icpId} /> : null}
                        {typeof rec.fit_score === "number" ? (
                          <span>{rec.fit_score}/100</span>
                        ) : null}
                        {typeof rec.icp_version_scored === "number" ? (
                          <span>scored v{rec.icp_version_scored}</span>
                        ) : null}
                        {typeof rec.intent_level === "string" ? (
                          <span className={`chip chip-intent-${rec.intent_level}`}>
                            intent: {rec.intent_level}
                          </span>
                        ) : null}
                      </div>
                      {Array.isArray(rec.fit_reasons) && rec.fit_reasons.length > 0 ? (
                        <ul className="icp-fit-reasons">
                          {(rec.fit_reasons as unknown[]).map((r, i) => (
                            <li key={i}>{String(r)}</li>
                          ))}
                        </ul>
                      ) : null}
                      {typeof rec.fit_scored_at === "string" ? (
                        <p className="mirror-count">
                          Last scored {fieldValue(rec.fit_scored_at)}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {(recordTable === "contacts" || recordTable === "accounts") &&
                  typeof rec.relationship === "string" &&
                  rec.relationship !== "cold" ? (
                    // T####### — a warm/partner/customer/personal record is skipped by
                    // every outreach pull; say so above the fold.
                    <div className="relationship-banner" role="note">
                      <span className={`chip chip-rel-${rec.relationship}`}>
                        {relationshipLabel(rec.relationship)}
                      </span>
                      {typeof rec.relationship_note === "string" && rec.relationship_note ? (
                        <span className="relationship-note">{rec.relationship_note}</span>
                      ) : null}
                    </div>
                  ) : null}

                  {recordTable === "contacts" && newsletterOptOutText(rec) ? (
                    <div className="relationship-banner" role="note">
                      <span className="chip chip-warn">Newsletter opt-out</span>
                      <span className="relationship-note">{newsletterOptOutText(rec)}</span>
                    </div>
                  ) : null}

                  <dl className="drawer-dl">
                    {fieldKeys.map((k) => (
                      <div key={k} className="drawer-row">
                        <dt>{fieldLabel(k)}</dt>
                        <dd>{fieldValue(rec[k])}</dd>
                      </div>
                    ))}
                  </dl>

                  <EntityLookupPills recordTable={recordTable} record={rec} />

                  {recordTable === "contacts" ? (
                    <ContactIdentitiesPanel
                      canonical={data.canonical}
                      currentId={data.record_id}
                    />
                  ) : null}

                  {/* T####### — manual add of existing contacts to campaigns,
                      both directions. Refreshes the drawer once on close so
                      the member / campaign related lists show the new rows. */}
                  {recordTable === "contacts" ? (
                    <ContactAddToCampaignButton
                      key={`cm-add-${data.record_id}`}
                      contactId={data.record_id}
                      contactName={data.name}
                      onAdded={() => reload()}
                    />
                  ) : null}
                  {recordTable === "campaigns" ? (
                    <CampaignAddContactsSection
                      key={`cm-add-${data.record_id}`}
                      campaignId={data.record_id}
                      campaignName={data.name}
                      onAdded={() => reload()}
                    />
                  ) : null}
                  {recordTable === "campaigns" ? (
                    <NewsletterListSection
                      key={`nl-${data.record_id}`}
                      campaignId={data.record_id}
                      reloadKey={reloadKey}
                    />
                  ) : null}

                  {isProject ? (
                    <ProjectDrawerPanels
                      projectId={data.record_id}
                      reloadKey={reloadKey}
                      projectType={
                        typeof rec.project_type === "string" ? rec.project_type : null
                      }
                      taskFirst={taskFirst}
                      editing={false}
                      work={data.work}
                      onSaved={() => reload()}
                    />
                  ) : null}

                  {usesRelatedLists ? (
                    <EntityRelatedLists
                      key={`related-${data.record_id}-${reloadKey}`}
                      userId={userId}
                      hostTable={recordTable as RelatedListHost}
                      hostId={data.record_id}
                      hostName={data.name}
                      hostSlug={hostSlug}
                      accountSlug={accountSlug}
                      dealSlug={dealSlug}
                      onChanged={() => reload()}
                    />
                  ) : null}

                  {usesRelatedPanel ? (
                    <section className="drawer-section">
                      <RelatedPanel
                        key={`related-${data.record_id}-${reloadKey}`}
                        table={String(recordTable)}
                        id={data.record_id}
                      >
                        <h3>Related</h3>
                      </RelatedPanel>
                    </section>
                  ) : null}

                  {gooseOn ? (
                    <GooseRecordItem
                      table={target.table}
                      id={target.id}
                      label={data.name || undefined}
                    />
                  ) : null}

                  {recordTable === "deals" ? (
                    <DealLineItemsPanel
                      key={`line-items-${data.record_id}`}
                      dealId={data.record_id}
                    />
                  ) : null}

                  {recordTable === "campaigns" ? (
                    <CampaignProductsPanel
                      key={`campaign-products-${data.record_id}`}
                      campaignId={data.record_id}
                    />
                  ) : null}

                  {recordTable === "accounts" ? (
                    <CasesPanel
                      key={`cases-${data.record_id}`}
                      accountId={data.record_id}
                    />
                  ) : null}

                  {!usesTabbedRelated && related.length ? (
                    <section className="drawer-section">
                      <h3>Related</h3>
                      <RelatedChips related={related} />
                    </section>
                  ) : null}

                  {/* Tabbed hosts (related-list entities + projects): tasks/
                      comments/activity live in tabs. Keep Approvals here;
                      other entities keep full Open work. */}
                  {data.work &&
                  (usesTabbedRelated
                    ? data.work.approvals.length > 0
                    : data.work.tasks.length ||
                      data.work.approvals.length ||
                      data.work.comments.length) ? (
                    <section className="drawer-section">
                      <h3>{usesTabbedRelated ? "Approvals" : "Open work"}</h3>
                      <RelatedWorkFooter
                        work={
                          usesTabbedRelated
                            ? {
                                tasks: [],
                                comments: [],
                                approvals: data.work.approvals,
                              }
                            : data.work
                        }
                      />
                    </section>
                  ) : null}

                  {showRecentActivity ? (
                    <section className="drawer-section">
                      <h3>Recent activity</h3>
                      <ul className="drawer-activity">
                        {activity.map((a) => {
                          const href = wikiUrl(a.wiki_path);
                          const when = a.occurred_at
                            ? new Date(a.occurred_at).toLocaleDateString()
                            : "—";
                          return (
                            <li key={a.id}>
                              <span className="when">{when}</span>
                              <span className="atype">{activityLabel(a.type)}</span>
                              <span className="asummary">
                                {a.summary || "(no summary)"}
                                {href ? (
                                  <>
                                    {" "}
                                    <a href={href} target="_blank" rel="noreferrer">
                                      wiki
                                    </a>
                                  </>
                                ) : null}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ) : null}

                  {!crudEditable ? (
                    <p className="task-desc drawer-footnote">
                      Read-only — {String(recordTable)} isn&apos;t a Cockpit CRUD
                      table (campaign members / SDR prospects are out of scope
                      for direct edit).
                    </p>
                  ) : null}

                  {isEntityMergeTable(recordTable) ? (
                    <EntityMergePanel
                      key={`merge-${data.record_id}-${reloadKey}`}
                      table={recordTable}
                      recordId={data.record_id}
                      recordName={data.name}
                    />
                  ) : null}
                </>
              )}
            </>
          ) : null}
            </>
          )}
        </div>
        </DrawerRefreshTickContext.Provider>
        {/* The Goose bar, drawer form: last child of the aside (§7.3). New UI
            only — goose-bar.css turns the aside into a flex column around it. */}
        {gooseOn && gooseContext ? (
          <GooseBar form="drawer" context={gooseContext} initialMode={target.goose} />
        ) : null}
      </aside>

      <Modal
        open={archiveOpen}
        title={data ? `Archive ${data.name || data.record_id}?` : "Archive?"}
        onClose={() => !archiveBusy && setArchiveOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={archiveBusy}
              onClick={() => setArchiveOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-bad"
              disabled={archiveBusy}
              onClick={() => void onConfirmArchive()}
            >
              {archiveBusy ? "Archiving…" : "Archive"}
            </button>
          </>
        }
      >
        {archiveError ? <div className="error">{archiveError}</div> : null}
        <p style={{ marginTop: 0 }}>
          This is a soft archive, not a delete — it writes this table&apos;s
          terminal status value (e.g. <code>cancelled</code> / <code>archived</code>
          /&nbsp;<code>inactive</code>, per its own DB CHECK constraint) through
          the same provenance chokepoint as every other field write. The row
          and its history stay intact; nothing is removed from Postgres or git.
        </p>
        {recordTable === "deals" ? (
          <p style={{ marginBottom: 0, opacity: 0.75 }}>
            Deals have no neutral archival value (status is
            open/won/lost/stalled — every value asserts a real sales outcome),
            so this will return a 501. Set <code>stage</code>/<code>status</code>{" "}
            explicitly via Edit instead.
          </p>
        ) : null}
      </Modal>

      <QuickCreateModals
        userId={userId}
        mode={createMode}
        related={
          data
            ? { type: linkType, id: data.record_id, label: data.name || undefined }
            : undefined
        }
        defaultDomain="shared"
        onClose={() => {
          setCreateMode(null);
          reload();
        }}
      />
    </DrawerRecentLabelContext.Provider>
  );
}
