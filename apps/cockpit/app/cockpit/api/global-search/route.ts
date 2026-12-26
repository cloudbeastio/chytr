import { matchRuntimes, runtimeTypeLabel } from "@/lib/agentDetail";
import { listAgentRuntimes } from "@/lib/cbmain";
import { deepLinkPath } from "@/lib/deepLink";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { matchEntries } from "@/lib/capabilityRegistry";
import { looksLikeShortId } from "@/lib/shortId";

const LIMIT_PER_GROUP = 5;
const MIN_QUERY_LEN = 2;

/** Escape the PostgREST filter delimiters that would otherwise break out of
 * the `ilike` expression rather than matching literally — same treatment as
 * `/cockpit/api/accounts/search` and `/cockpit/api/records/search`. */
function safeLike(q: string): string {
  return q.replace(/[(),]/g, " ").replace(/%/g, "\\%");
}

type ResultItem = {
  id: string;
  label: string;
  secondary: string | null;
  href: string;
};

type Group = { kind: string; label: string; items: ResultItem[] };

type ShortIdMatch = {
  entity: "task" | "work_item";
  id: string;
  short_id: string;
  title: string | null;
} | null;

/**
 * GET /cockpit/api/global-search?q= — the top-bar search's data source
 * (T#######). the operator's report: "the search in the top is not working." Root
 * cause was two-fold, not one bug —
 *
 * 1. The top bar carried only `ShortIdLookup` (now `GlobalSearch`), which
 *    deliberately resolved ONLY `T123`/`W45` short ids by design — typing a
 *    task title or a contact/account/deal name matched nothing, because
 *    nothing in the app ever queried for it.
 * 2. Even a short-id hit was a dead end: `short_id_resolve` returns
 *    `href: "/tasks?open=<uuid>"` / `"/work-items?item=<uuid>"`, but no page
 *    ever read those query params before this task — the drawer never
 *    opened, the shell just landed on the bare list.
 *
 * (2) is fixed by `EntityDrawerProvider`'s URL sync (`lib/deepLink.ts`),
 * which now opens the shared entity drawer from `?open=` on every page. This
 * route fixes (1): a short text query fans out to `ilike` name/title
 * searches across tasks, accounts, contacts, and deals (capped per group —
 * a ranking cap, not a hidden truncation, same convention as the existing
 * per-table typeahead routes), plus a short-id resolve when the query looks
 * like one. Every result carries a ready-made `href` (`lib/deepLink.ts`,
 * the same scheme `openEntity(table, id)` already understands) so the
 * caller can either `openEntity()` directly (same-tab, no navigation) or
 * navigate to `href` from anywhere.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const q = (new URL(request.url).searchParams.get("q") || "").trim();
  if (q.length < MIN_QUERY_LEN) {
    return jsonOk({ ok: true, query: q, groups: [] });
  }

  try {
    const groups: Group[] = [];

    // Pages group (T####### slice 1): in-process match against the capability
    // registry — no DB query beyond the admin lookup, which gates adminOnly
    // entries and fails closed (isWorkspaceAdmin returns false on error).
    const isAdmin = await isWorkspaceAdmin(auth.sb, auth.user.id);
    const pages = matchEntries(q, isAdmin).slice(0, LIMIT_PER_GROUP);
    if (pages.length) {
      groups.push({
        kind: "page",
        label: "Pages",
        items: pages.map((e) => ({
          id: e.key,
          label: e.label,
          secondary: e.section,
          href: e.route,
        })),
      });
    }

    // Agents group (T#######): agent runtimes by name or type. In-process
    // match over ops_agent_runtime_list (a few dozen rows); a failed list
    // drops the group rather than the whole search.
    try {
      const runtimes = await listAgentRuntimes(auth.sb, { includeDisabled: true });
      const agents = matchRuntimes(q, runtimes).slice(0, LIMIT_PER_GROUP);
      if (agents.length) {
        groups.push({
          kind: "agent",
          label: "Agents",
          items: agents.map((r) => ({
            id: r.id,
            label: r.name,
            secondary:
              runtimeTypeLabel(r.runtime) + (r.enabled === false ? " · disabled" : ""),
            href: deepLinkPath("agent_runtimes", r.id),
          })),
        });
      }
    } catch {
      /* additive group — never fail the search on it */
    }

    if (looksLikeShortId(q)) {
      const { data, error } = await auth.sb.rpc("short_id_resolve", { p_input: q });
      if (error) throw new Error(error.message);
      const match = (data as { match?: ShortIdMatch } | null)?.match ?? null;
      if (match) {
        const table = match.entity === "work_item" ? "work_items" : "tasks";
        groups.push({
          kind: "short_id",
          label: "Short id",
          items: [
            {
              id: match.id,
              label: [match.short_id, match.title].filter(Boolean).join(" — "),
              secondary: null,
              href: deepLinkPath(table, match.id),
            },
          ],
        });
      }
    }

    const safe = safeLike(q);
    const [tasksRes, accountsRes, contactsRes, dealsRes] = await Promise.all([
      auth.sb
        .from("tasks")
        .select("id, short_id, title, status")
        .ilike("title", `%${safe}%`)
        .order("title")
        .limit(LIMIT_PER_GROUP),
      auth.sb
        .from("accounts")
        .select("id, name, domain")
        .ilike("name", `%${safe}%`)
        .order("name")
        .limit(LIMIT_PER_GROUP),
      auth.sb
        .from("contacts")
        .select("id, full_name, email")
        .ilike("full_name", `%${safe}%`)
        .order("full_name")
        .limit(LIMIT_PER_GROUP),
      auth.sb
        .from("deals")
        .select("id, name, stage")
        .ilike("name", `%${safe}%`)
        .order("name")
        .limit(LIMIT_PER_GROUP),
    ]);
    if (tasksRes.error) throw new Error(tasksRes.error.message);
    if (accountsRes.error) throw new Error(accountsRes.error.message);
    if (contactsRes.error) throw new Error(contactsRes.error.message);
    if (dealsRes.error) throw new Error(dealsRes.error.message);

    type TaskRow = { id: string; short_id: string | null; title: string | null; status: string | null };
    type AccountRow = { id: string; name: string | null; domain: string | null };
    type ContactRow = { id: string; full_name: string | null; email: string | null };
    type DealRow = { id: string; name: string | null; stage: string | null };

    const tasks = (tasksRes.data ?? []) as TaskRow[];
    const accounts = (accountsRes.data ?? []) as AccountRow[];
    const contacts = (contactsRes.data ?? []) as ContactRow[];
    const deals = (dealsRes.data ?? []) as DealRow[];

    if (tasks.length) {
      groups.push({
        kind: "task",
        label: "Tasks",
        items: tasks.map((t) => ({
          id: t.id,
          label: t.title || t.id,
          secondary: [t.short_id, t.status].filter(Boolean).join(" · ") || null,
          href: deepLinkPath("tasks", t.id),
        })),
      });
    }
    if (accounts.length) {
      groups.push({
        kind: "account",
        label: "Accounts",
        items: accounts.map((a) => ({
          id: a.id,
          label: a.name || a.id,
          secondary: a.domain,
          href: deepLinkPath("accounts", a.id),
        })),
      });
    }
    if (contacts.length) {
      groups.push({
        kind: "contact",
        label: "Contacts",
        items: contacts.map((c) => ({
          id: c.id,
          label: c.full_name || c.id,
          secondary: c.email,
          href: deepLinkPath("contacts", c.id),
        })),
      });
    }
    if (deals.length) {
      groups.push({
        kind: "deal",
        label: "Deals",
        items: deals.map((d) => ({
          id: d.id,
          label: d.name || d.id,
          secondary: d.stage,
          href: deepLinkPath("deals", d.id),
        })),
      });
    }

    return jsonOk({ ok: true, query: q, groups });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
