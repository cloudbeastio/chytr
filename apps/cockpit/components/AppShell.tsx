"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiGet } from "@/lib/api/client";
import {
  NAV_SECTION_ICONS,
  type NavSectionKey,
} from "@/components/navSectionIcons";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { GlobalSearch } from "@/components/GlobalSearch";
import { DESTINATION_ICONS } from "@/components/gooseIcons";
import { BrandMark } from "@/components/BrandMark";
import { GooseSideLists } from "@/components/GooseSideLists";
import { GooseBar } from "@/components/goose/GooseBar";
import {
  recordRecent,
  seedNavItems,
  setRailCollapsed,
  useRailCollapsed,
} from "@/components/navItemsStore";
import { readyCount } from "@/lib/approvalQueueView";
import {
  CAPABILITY_REGISTRY,
  FOUR_DESTINATIONS,
  NEW_UI_USER_PREF_KEY,
} from "@/lib/capabilityRegistry";
import type { GooseContextRef } from "@/lib/goose/contracts";
import {
  THEME_USER_PREF_KEY,
  brandHref,
  pageHref,
  resolveTheme,
  type CockpitTheme,
} from "@/lib/navPrefs";
import { createClient } from "@/lib/supabase/client";

type LauncherRuntime = { id: string; name: string; enabled: boolean };

type NavItem =
  | { href: string; label: string }
  | { href?: undefined; label: string; soon: true };

type NavGroup = { label: NavSectionKey; items: NavItem[] };

// Section order (the operator, 2026-09-24 — T#######; Support added 2026-10-02 — T#######):
// Quick -> Relationships -> Marketing -> Sales -> Work -> Support -> Agents ->
// Automations -> Admin.
const NAV: NavGroup[] = [
  {
    label: "Quick",
    items: [
      { href: "/dash", label: "Dash" },
      { href: "/goals", label: "Goals" },
      { href: "/approvals", label: "Approvals" },
      { href: "/calendar", label: "Calendar" },
    ],
  },
  {
    label: "Relationships",
    items: [
      { href: "/accounts", label: "Accounts" },
      { href: "/contacts", label: "Contacts" },
      { href: "/activities", label: "Activities" },
      { href: "/territories", label: "Territories" },
    ],
  },
  {
    // Marketing sidebar section (Task 7b, T#######) — surfaces the headless
    // Marketing Engine content (marketing_content_items) and its ICP
    // definitions (icp_profiles) in Cockpit. v1 is read-only, two surfaces;
    // see (internal design doc)
    // visualization-plan.md §3.1. Deliberately NOT nested under /marketing —
    // that path is the Campaigns surface (Task 7c rename target), kept
    // separate so the two builds don't collide on the same route folder.
    label: "Marketing",
    items: [
      { href: "/marketing-content", label: "Content" },
      { href: "/marketing-icp", label: "ICP" },
      { href: "/assets", label: "Assets" },
    ],
  },
  {
    label: "Sales",
    items: [
      { href: "/campaigns", label: "Campaigns" },
      { href: "/pipeline", label: "Pipeline" },
      { href: "/sales", label: "Deals" },
      { href: "/products", label: "Products" },
    ],
  },
  {
    label: "Work",
    items: [
      { href: "/desks", label: "Desks" },
      { href: "/escalations", label: "Escalations" },
      { href: "/tasks", label: "Tasks" },
      { href: "/work-items", label: "Work Items" },
      { href: "/pull-requests", label: "PRs" },
    ],
  },
  {
    label: "Support",
    items: [{ href: "/cases", label: "Cases" }],
  },
  {
    label: "Agents",
    items: [
      { href: "/settings/agents", label: "Agents" },
      { href: "/settings/routines", label: "Routines" },
      { href: "/settings/knowledge", label: "Knowledge" },
      { href: "/queue", label: "Queues" },
      { href: "/logs", label: "Logs" },
    ],
  },
  {
    // Jev Automations (T#######) — LLM registry / classification / workflow-graph
    // product, per (internal design doc)
    // workflow-plan.md. "Decision Flows" (not "Workflows") deliberately avoids the
    // sidebar label collision with Automations > Workflows (workflow_templates — a distinct
    // object per that plan's §2.1.2 F1 finding and the standing mandate in
    // (internal design doc)
    // §A1: workflow templates / workflow tasks / decision flows must stay visually
    // distinct). LLMs and Classifiers bodies are sister-task stubs. Decision
    // Flows is the list, create, and graph editor. Decisions is the Rank-1 panel.
    label: "Automations",
    items: [
      { href: "/settings/llms", label: "LLMs" },
      { href: "/settings/classifiers", label: "Classifiers" },
      { href: "/settings/decision-flows", label: "Decision Flows" },
      { href: "/decisions", label: "Decisions" },
      { href: "/settings/workflows", label: "Workflows" },
      { href: "/settings/workflow-triggers", label: "Workflow Triggers" },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/settings/integrations", label: "Integrations" },
      { href: "/settings/keys", label: "API Keys" },
      { href: "/settings/users", label: "Users" },
      { href: "/settings/permission-sets", label: "Perm Sets" },
      { href: "/settings/domains", label: "Domains" },
      // Email sorting rules + the test-mode report (T#######).
      { href: "/settings/email-rules", label: "Email rules" },
      // Goose chat anywhere (T#######). New UI only: see LEGACY_NAV below.
      { href: "/settings/goose", label: "Goose" },
      { href: "/settings/approvals", label: "Approval types" },
      { href: "/health", label: "KG Health" },
      { href: "/meeting-pipeline", label: "Meeting Pipeline" },
      { href: "/notifications", label: "Notifications" },
    ],
  },
];

const NAV_EXPANDED_KEY = "cockpit.nav.expanded";

/** Destinations that exist only with New UI on. The grouped (legacy) nav never
 * lists them, so New UI off stays exactly as it was. */
const NEW_UI_ONLY_HREFS = new Set<string>(["/settings/goose"]);
const LEGACY_NAV: NavGroup[] = NAV.map((g) => ({
  ...g,
  items: g.items.filter((i) => !("href" in i && i.href && NEW_UI_ONLY_HREFS.has(i.href))),
}));
const LEGACY_NAV_MEMBER: NavGroup[] = LEGACY_NAV.filter((g) => g.label !== "Admin");

/** "owner@example.com" → "J"; "jane.doe@x" → "JD" (Goose mobile avatar). */
function initials(email: string | null): string {
  const local = (email ?? "").split("@")[0] ?? "";
  const parts = local.split(/[._-]+/).filter(Boolean);
  const out = parts.slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
  return out || "?";
}

function shortEmail(email: string | null): string {
  if (!email) return "Account";
  const [local, domain] = email.split("@");
  if (!domain) return email;
  if (local.length <= 12) return email;
  return `${local.slice(0, 10)}…@${domain}`;
}

/** Sidebar label for a page in Recent: the nav label for its route (longest
 * matching prefix), else the last path segment, title-cased. */
function pageLabel(pathname: string): string {
  let best = "";
  let label = "";
  const routes: Array<[string, string]> = [
    ...NAV.flatMap((g) =>
      g.items.flatMap((i) => ("href" in i && i.href ? [[i.href, i.label] as [string, string]] : [])),
    ),
    ...FOUR_DESTINATIONS.map((d) => [d.route, d.label] as [string, string]),
    ["/settings/organization", "Organization settings"],
    ["/settings", "Settings"],
  ];
  for (const [href, l] of routes) {
    if (navActive(pathname, href) && href.length > best.length) {
      best = href;
      label = l;
    }
  }
  if (label) return label;
  const seg = pathname.split("/").filter(Boolean).pop() ?? "";
  // T#######: a record id in the path is never a page label.
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(seg) || /^[0-9a-f]{8,}$/i.test(seg)) {
    return "Page";
  }
  const words = seg.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Page";
}

/** Page-form Goose context: the route plus the capability whose route is the
 * longest prefix of it (T#######, design §7.3). */
function gooseRouteContext(pathname: string): GooseContextRef {
  let best: { key: string; label: string; route: string } | undefined;
  for (const entry of CAPABILITY_REGISTRY) {
    if (!entry.route || entry.route === "/") continue;
    if (navActive(pathname, entry.route) && (!best || entry.route.length > best.route.length)) {
      best = entry;
    }
  }
  let dest: { label: string; route: string } | undefined;
  for (const d of FOUR_DESTINATIONS) {
    if (navActive(pathname, d.route) && (!dest || d.route.length > dest.route.length)) dest = d;
  }
  const label =
    dest && (!best || dest.route.length >= best.route.length)
      ? dest.label
      : best
        ? best.label
        : pageLabel(pathname);
  const deskMatch = pathname.match(
    /^\/desks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i,
  );
  const deskId = deskMatch?.[1];
  const routeCtx: GooseContextRef = best
    ? { kind: "route", route: pathname, label, capability_key: best.key }
    : { kind: "route", route: pathname, label };
  if (deskId) return { ...routeCtx, desk_id: deskId };
  return routeCtx;
}

/** The four destinations already sit in the rail; Recent skips them. */
const RAIL_ROUTES = new Set<string>(FOUR_DESTINATIONS.map((d) => d.route));
/** Meta pages that should not pollute Recents / full History. */
const NAV_SKIP_RECENT_ROUTES = new Set<string>([...RAIL_ROUTES, "/history"]);

function navActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function groupHasActive(pathname: string, group: NavGroup): boolean {
  return group.items.some(
    (item) => "href" in item && item.href && navActive(pathname, item.href),
  );
}

function readExpanded(): Partial<Record<NavSectionKey, boolean>> | null {
  try {
    const raw = localStorage.getItem(NAV_EXPANDED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<NavSectionKey, boolean>>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeExpanded(state: Partial<Record<NavSectionKey, boolean>>) {
  try {
    localStorage.setItem(NAV_EXPANDED_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / private mode */
  }
}

function defaultExpanded(
  pathname: string,
): Partial<Record<NavSectionKey, boolean>> {
  const next: Partial<Record<NavSectionKey, boolean>> = { Quick: true };
  for (const group of NAV) {
    if (groupHasActive(pathname, group)) next[group.label] = true;
  }
  return next;
}

export function AppShell({
  email,
  userId = null,
  isAdmin = false,
  fourDestinations = false,
  theme: savedTheme = null,
  pins = null,
  orgName = null,
  orgLogo = false,
  children,
}: {
  email: string | null;
  userId?: string | null;
  isAdmin?: boolean;
  /** New UI theme from user_metadata.cockpit_theme (black by default). */
  theme?: unknown;
  /** New UI pinned items from user_metadata.cockpit_pins. */
  pins?: unknown;
  /** Organization profile (Settings → Organization): name, and whether a
   * logo is set. The New UI shows the logo top left. */
  orgName?: string | null;
  orgLogo?: boolean;
  /** T####### slice 1 — true swaps the grouped nav for the four-destination
   * rail; false (the default) renders today's nav byte-identically. */
  fourDestinations?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  // Admin section is owner|admin only (T#######); members never see it.
  const nav = isAdmin ? LEGACY_NAV : LEGACY_NAV_MEMBER;
  const drawer = useEntityDrawerOptional();
  // The page-form Goose bar reads the current page (New UI only).
  const gooseContext = useMemo(() => gooseRouteContext(pathname), [pathname]);
  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Optimistic value while a save is in flight; otherwise the server prop.
  const [pendingNewUi, setPendingNewUi] = useState<boolean | null>(null);
  const newUi = pendingNewUi ?? fourDestinations;
  const newUiSaving = pendingNewUi !== null;
  // New UI theme: the saved choice, or the one being saved right now.
  const [pendingTheme, setPendingTheme] = useState<CockpitTheme | null>(null);
  const theme: CockpitTheme = pendingTheme ?? resolveTheme(savedTheme);
  // Saving until the refreshed server prop catches up with the choice.
  const themeSaving =
    pendingTheme !== null && pendingTheme !== resolveTheme(savedTheme);
  // New UI rail collapsed to icons (desktop); expands while hovered.
  const railCollapsed = useRailCollapsed();
  const menuRef = useRef<HTMLDivElement>(null);
  // Goose look (T#######): the mobile bottom tabs replace the slide-out
  // sidebar, so the account menu gets a second home in the top bar.
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  // Inbox badge: ready pending approvals (same rows + filter as /approvals).
  const [inboxReady, setInboxReady] = useState(0);

  // Top-right agent launcher (the operator, 2026-08-09 — "top right nav position,
  // important to see on mobile"). Lists enabled runtimes; each opens that
  // agent's record in the entity drawer (T#######), where its sessions live
  // and a run can be started.
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [runtimes, setRuntimes] = useState<LauncherRuntime[]>([]);
  const agentsRef = useRef<HTMLDivElement>(null);

  const [expanded, setExpanded] = useState<
    Partial<Record<NavSectionKey, boolean>>
  >(() => defaultExpanded(pathname));
  const [hydratedNav, setHydratedNav] = useState(false);

  useEffect(() => {
    const saved = readExpanded();
    if (saved) {
      const merged = { ...saved };
      for (const group of nav) {
        if (groupHasActive(pathname, group)) merged[group.label] = true;
      }
      setExpanded(merged);
    } else {
      setExpanded(defaultExpanded(pathname));
    }
    setHydratedNav(true);
    // pathname intentionally omitted — hydrate once from storage; active
    // section auto-open handled below when route changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hydratedNav) return;
    setExpanded((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const group of nav) {
        if (groupHasActive(pathname, group) && !next[group.label]) {
          next[group.label] = true;
          changed = true;
        }
      }
      if (changed) writeExpanded(next);
      return changed ? next : prev;
    });
  }, [pathname, hydratedNav, nav]);

  function toggleGroup(label: NavSectionKey) {
    setExpanded((prev) => {
      const next = { ...prev, [label]: !prev[label] };
      writeExpanded(next);
      return next;
    });
  }

  useEffect(() => {
    setNavOpen(false);
    setAgentsOpen(false);
  }, [pathname]);

  // Pinned / Recent lists (New UI only): seed the shared store, then log
  // each page visit as a recent. Records opened in the drawer log themselves.
  useEffect(() => {
    seedNavItems({ enabled: fourDestinations, userId, pins });
  }, [fourDestinations, userId, pins]);

  useEffect(() => {
    if (!fourDestinations || NAV_SKIP_RECENT_ROUTES.has(pathname)) return;
    recordRecent({
      href: pageHref(pathname, window.location.search),
      label: pageLabel(pathname),
    });
  }, [fourDestinations, pathname]);

  function toggleRail() {
    setRailCollapsed(!railCollapsed);
  }

  useEffect(() => {
    if (fourDestinations) return; // the New UI has no Agents dropdown
    void (async () => {
      try {
        const data = await apiGet<{ ok: true; runtimes: LauncherRuntime[] }>(
          "/cockpit/api/runtimes",
        );
        setRuntimes((data.runtimes ?? []).filter((r) => r.enabled !== false));
      } catch {
        /* launcher is additive — a failed list must never break the shell */
      }
    })();
  }, [fourDestinations]);

  useEffect(() => {
    if (!fourDestinations) return;
    let cancelled = false;
    async function loadInbox() {
      try {
        const data = await apiGet<{
          approvals?: Array<{ dep_state?: string; queue_hidden?: boolean }>;
        }>("/cockpit/api/approvals");
        if (!cancelled) setInboxReady(readyCount(data.approvals ?? []));
      } catch {
        /* the badge is additive — a failed count must never break the shell */
      }
    }
    void loadInbox();
    function onFocus() {
      void loadInbox();
    }
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [fourDestinations, pathname]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      const t = e.target as Node;
      if (
        !menuRef.current?.contains(t) &&
        !mobileMenuRef.current?.contains(t)
      )
        setMenuOpen(false);
      if (!agentsRef.current?.contains(e.target as Node)) setAgentsOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setNavOpen(false);
        setAgentsOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = navOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [navOpen]);

  // Per-user "New UI" toggle: saves the choice to the user's own auth
  // metadata, then refreshes so the server layout re-renders the nav.
  async function toggleNewUi() {
    if (newUiSaving) return;
    const next = !newUi;
    setPendingNewUi(next);
    try {
      const sb = createClient();
      const { error } = await sb.auth.updateUser({
        data: { [NEW_UI_USER_PREF_KEY]: next },
      });
      // Re-render the server layout so the nav follows the saved choice.
      if (!error) router.refresh();
    } catch {
      /* leave the nav as it was; the pill snaps back below */
    } finally {
      setPendingNewUi(null);
    }
  }

  // New UI theme: applied at once (data-theme on the shell), saved to the
  // user's own metadata so it loads the same way next time.
  async function toggleTheme() {
    if (themeSaving) return;
    const next: CockpitTheme = theme === "light" ? "dark" : "light";
    setPendingTheme(next);
    try {
      const sb = createClient();
      const { error } = await sb.auth.updateUser({
        data: { [THEME_USER_PREF_KEY]: next },
      });
      if (!error) {
        router.refresh();
        return;
      }
    } catch {
      /* fall through: snap back to the saved theme */
    }
    setPendingTheme(null);
  }

  async function signOut() {
    const sb = createClient();
    // scope "local": end only this browser's session. supabase-js defaults to
    // "global", which revokes every session for the user (other browsers and
    // devices, plus MCP/OAuth connector tokens), so one Sign out click logged
    // the user out everywhere.
    await sb.auth.signOut({ scope: "local" });
    router.push("/login");
    router.refresh();
  }

  const renderAccount = (ref: typeof menuRef) => (
    <div className="account" ref={ref}>
      <button
        type="button"
        className="account-btn"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        onClick={() => setMenuOpen((v) => !v)}
      >
        {ref === mobileMenuRef || fourDestinations ? (
          <span className="goose-avatar" aria-label={email ?? "Account"}>
            {initials(email)}
          </span>
        ) : null}
        <span className="account-email">{shortEmail(email)}</span>
        <span className="account-caret" aria-hidden>
          ▾
        </span>
      </button>
      {menuOpen ? (
        <div className="account-menu" role="menu">
          {email ? (
            <div className="account-menu-email" title={email}>
              {email}
            </div>
          ) : null}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={newUi}
            className="account-menu-item account-menu-toggle"
            disabled={newUiSaving}
            onClick={() => void toggleNewUi()}
          >
            <span>New UI</span>
            <span className={`toggle-pill${newUi ? " on" : ""}`} aria-hidden>
              {newUi ? "On" : "Off"}
            </span>
          </button>
          {fourDestinations ? (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={theme === "light"}
              aria-label={`Theme: ${theme === "light" ? "Light" : "Dark"}. Switch to ${theme === "light" ? "Dark" : "Light"}`}
              className="account-menu-item account-menu-toggle"
              disabled={themeSaving}
              onClick={() => void toggleTheme()}
            >
              <span>Theme</span>
              <span className="toggle-pill on" aria-hidden>
                {theme === "light" ? "Light" : "Dark"}
              </span>
            </button>
          ) : null}
          {fourDestinations ? (
            <div
              className="account-menu-item muted"
              role="menuitem"
              aria-disabled="true"
              title="User settings are coming soon"
            >
              User settings (coming soon)
            </div>
          ) : null}
          {/* New UI: this menu holds the user's own settings only (the operator,
              2026-12-17). Every page lives in the rail and on /org. */}
          {fourDestinations ? null : (
            <>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/agents"
                onClick={() => setMenuOpen(false)}
              >
                Agents
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/routines"
                onClick={() => setMenuOpen(false)}
              >
                Routines
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/knowledge"
                onClick={() => setMenuOpen(false)}
              >
                Knowledge
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/workflows"
                onClick={() => setMenuOpen(false)}
              >
                Workflows
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/integrations"
                onClick={() => setMenuOpen(false)}
              >
                Integrations
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/keys"
                onClick={() => setMenuOpen(false)}
              >
                API keys
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/permission-sets"
                onClick={() => setMenuOpen(false)}
              >
                Permission sets
              </Link>
              <Link
                role="menuitem"
                className="account-menu-item"
                href="/settings/approvals"
                onClick={() => setMenuOpen(false)}
              >
                Approval types
              </Link>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="account-menu-item danger"
            onClick={() => void signOut()}
          >
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      className={fourDestinations ? "app-shell goose" : "app-shell"}
      data-theme={fourDestinations ? theme : undefined}
      data-rail={fourDestinations && railCollapsed ? "collapsed" : undefined}
    >
      <aside className={`sidebar${navOpen ? " open" : ""}`} aria-label="App">
        <div className="sidebar-top">
          <Link
            href={brandHref(fourDestinations)}
            className="brand"
            onClick={() => setNavOpen(false)}
          >
            {fourDestinations ? (
              <BrandMark logo={orgLogo} name={orgName} />
            ) : (
              <>
                Chytr <span>Cockpit</span>
              </>
            )}
          </Link>
          <button
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
          >
            ✕
          </button>
          {fourDestinations ? (
            <button
              type="button"
              className="goose-rail-toggle"
              aria-label={railCollapsed ? "Pin the sidebar open" : "Collapse the sidebar"}
              aria-pressed={railCollapsed}
              title={railCollapsed ? "Keep sidebar open" : "Collapse sidebar"}
              onClick={toggleRail}
            >
              {railCollapsed ? "»" : "«"}
            </button>
          ) : null}
        </div>

        <nav className="side-nav" aria-label="Primary">
          {fourDestinations ? (
            // Goose look (T#######): icon + label per destination, filled
            // active pill, Inbox ready-count badge. Styles live under
            // .app-shell.goose in globals.css; flag off never renders this.
            <div className="nav-group open four-destinations">
            <ul>
              {FOUR_DESTINATIONS.map((item) => {
                const active = navActive(pathname, item.route);
                const Icon = DESTINATION_ICONS[item.key];
                const badge = item.key === "inbox" ? inboxReady : 0;
                return (
                  <li key={item.key}>
                    <Link
                      href={item.route}
                      className={active ? "active" : undefined}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setNavOpen(false)}
                    >
                      <span className="goose-nav-left">
                        <Icon className="goose-nav-icon" />
                        <span>{item.label}</span>
                      </span>
                      {badge > 0 ? (
                        <b
                          className="goose-count"
                          aria-label={`${badge} ready`}
                        >
                          {badge}
                        </b>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
            <GooseSideLists
              currentHref={pageHref(pathname, "")}
              onNavigate={() => setNavOpen(false)}
            />
            </div>
          ) : (
          nav.map((group) => {
            const open = !!expanded[group.label];
            const Icon = NAV_SECTION_ICONS[group.label];
            const panelId = `nav-panel-${group.label.toLowerCase()}`;
            return (
              <div
                key={group.label}
                className={`nav-group${open ? " open" : ""}`}
              >
                <button
                  type="button"
                  className="nav-group-toggle"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.label)}
                >
                  <span className="nav-group-left">
                    <Icon className="nav-group-icon" />
                    <span className="nav-group-label">{group.label}</span>
                  </span>
                  <span className="nav-group-caret" aria-hidden>
                    {open ? "▾" : "▸"}
                  </span>
                </button>
                <ul id={panelId} hidden={!open}>
                  {group.items.map((item) => {
                    if (!("href" in item) || !item.href) {
                      return (
                        <li key={item.label}>
                          <span
                            className="nav-soon"
                            title="Coming from Edge cockpit"
                          >
                            {item.label}
                            <em>soon</em>
                          </span>
                        </li>
                      );
                    }
                    const href = item.href;
                    if (href === "/escalations" && !isAdmin) return null;
                    const active = navActive(pathname, href);
                    return (
                      <li key={href}>
                        <Link
                          href={href}
                          className={active ? "active" : undefined}
                          aria-current={active ? "page" : undefined}
                          onClick={() => setNavOpen(false)}
                        >
                          {item.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })
          )}
        </nav>

        <div className="sidebar-foot">{renderAccount(menuRef)}</div>
      </aside>

      {navOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close navigation"
          onClick={() => setNavOpen(false)}
        />
      ) : null}

      <div className="app-body">
        <header className="mobile-bar">
          <button
            type="button"
            className="menu-toggle"
            aria-label="Open navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
          >
            <span />
            <span />
            <span />
          </button>
          {/* T#######: same rule as the desktop brand — Home in the New UI. */}
          <Link href={brandHref(fourDestinations)} className="brand brand-mobile">
            Cockpit
          </Link>
          {fourDestinations ? (
            // Reference header (T#######): "<org> › <page>" breadcrumb.
            <ol className="goose-crumbs" aria-label="Breadcrumb">
              <li>
                <Link href="/home">{orgName || "Chytr"}</Link>
              </li>
              <li>
                <span aria-current="page">{pageLabel(pathname)}</span>
              </li>
            </ol>
          ) : null}
          {/* Global search sits next to the agent launcher for the same
              reason that lives here — it is the one control that has to be
              reachable from every page, including on mobile (T#######). */}
          <GlobalSearch />
          {/* New UI: no Agents dropdown (the operator, 2026-12-17); agents live on
              /org. The legacy top bar keeps it. */}
          {fourDestinations ? null : (
            <div className="agent-launcher" ref={agentsRef}>
              <button
                type="button"
                className="agent-launcher-btn"
                aria-expanded={agentsOpen}
                aria-haspopup="menu"
                onClick={() => setAgentsOpen((v) => !v)}
              >
                <span aria-hidden>🤖</span>
                <span className="agent-launcher-label">Agents</span>
                <span className="account-caret" aria-hidden>
                  ▾
                </span>
              </button>
              {agentsOpen ? (
                <div className="agent-launcher-menu" role="menu">
                  {runtimes.length === 0 ? (
                    <div className="account-menu-email">No enabled runtimes</div>
                  ) : (
                    runtimes.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        role="menuitem"
                        className="account-menu-item"
                        onClick={() => {
                          setAgentsOpen(false);
                          drawer?.openEntity("agent_runtimes", r.id);
                        }}
                      >
                        {r.name}
                      </button>
                    ))
                  )}
                  <Link
                    role="menuitem"
                    className="account-menu-item muted"
                    href="/settings/agents"
                    onClick={() => setAgentsOpen(false)}
                  >
                    Manage agents…
                  </Link>
                </div>
              ) : null}
            </div>
          )}
          {fourDestinations ? (
            <div className="goose-mobile-account">
              {renderAccount(mobileMenuRef)}
            </div>
          ) : null}
        </header>
        <main className="main">{children}</main>
        {/* Goose chat anywhere (T#######, design §7.3): the page-form bar. New
            UI only; inert while a record drawer is open (the drawer has its
            own bar). goose-bar.css adds the bottom padding to .main. */}
        {fourDestinations ? (
          <GooseBar form="page" context={gooseContext} inert={(drawer?.depth ?? 0) > 0} />
        ) : null}
      </div>

      {fourDestinations ? (
        <nav className="goose-tabs" aria-label="Primary">
          {FOUR_DESTINATIONS.map((item) => {
            const active = navActive(pathname, item.route);
            const Icon = DESTINATION_ICONS[item.key];
            const badge = item.key === "inbox" ? inboxReady : 0;
            return (
              <Link
                key={item.key}
                href={item.route}
                className={active ? "goose-tab active" : "goose-tab"}
                aria-current={active ? "page" : undefined}
              >
                <span className="goose-tab-icon">
                  <Icon />
                  {badge > 0 ? (
                    <b className="goose-count" aria-label={`${badge} ready`}>
                      {badge}
                    </b>
                  ) : null}
                </span>
                <span className="goose-tab-label">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}
