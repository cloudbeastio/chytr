/**
 * The related-records reader (T#######, design §4.3).
 *
 * One executor for the whole relation registry. `lib/relationRegistry.ts`
 * declares WHAT the edges are; this file knows HOW to fetch either end of
 * each `via` shape, and how to turn a row into an `EntityRef`-shaped ref.
 *
 * Three rules it exists to hold:
 *  1. **Nothing is re-derived.** `ops.*` is not exposed through PostgREST, so
 *     those ends go through the SECURITY DEFINER RPCs the app already calls
 *     (`work_items_list`, `task_work_items`, `task_prs_list`,
 *     `ops_routines_list`, `ops_agent_runtime_list`).
 *  2. **The domain wall is applied server-side** (§3 "Domain-wall verdict"):
 *     a related row carrying its own domain must match the host's, or it is
 *     dropped before it reaches the browser. Rows with no domain column
 *     inherit their host's side and pass, exactly as `wallAllows` does.
 *  3. **Every relation degrades to empty on its own error.** One unreadable
 *     table (RLS, a missing RPC on an older DB) must never blank the drawer.
 *
 * Pure of React and of `next/server`, so `tests/cockpit-relation-registry.test.mjs`
 * can import it directly under `node --test`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { normDbDomain, wallAllows } from "@/lib/domain";
import {
  REL_GROUP_LABEL,
  REL_GROUPS,
  relationsFor,
  type RelGroup,
  type ResolvedRelation,
} from "@/lib/relationRegistry";

type Sb = SupabaseClient;
type Row = Record<string, unknown>;

/** Rows per group in the drawer. "View all →" carries the rest. */
export const RELATED_ROW_LIMIT = 5;

/**
 * How many rows a relation scans to COUNT. Every count is derived from rows
 * this reader has actually walled and turned into refs — never from
 * PostgREST's `{ count: "exact" }`, which counts at the database, i.e. before
 * the LD/CB wall drops a row, before the id set is deduped, and before the
 * target's own RLS has a say. That gap is what showed a CB host a badge of 9
 * over a "View all" list of 4.
 *
 * 200 is deliberately the same ceiling `loadOneRelation` clamps "View all" to,
 * so the badge can never promise more than the expanded list can show.
 */
export const COUNT_SCAN_LIMIT = 200;

export type RelatedRef = {
  table: string;
  id: string;
  label: string;
  /** Secondary line — a status, a repo, an owner. */
  sublabel?: string | null;
  status?: string | null;
  at?: string | null;
  external_href?: string | null;
};

export type RelatedGroupPayload = {
  key: RelGroup;
  label: string;
  sections: Array<{
    key: string;
    label: string;
    target: string;
    count: number;
    rows: RelatedRef[];
    gap?: string;
  }>;
};

export type RelatedPayload = {
  ok: true;
  table: string;
  id: string;
  domain: string | null;
  belongs_to: Array<{ key: string; label: string; ref: RelatedRef }>;
  groups: RelatedGroupPayload[];
  /** Registered relations that came back empty — named, so a missing link is visible. */
  not_linked: string[];
  /** Relation keys whose fetch failed, for the drawer's quiet footer. */
  errors: string[];
};

/* ------------------------------------------------------------------ *
 * Per-table shape: where it lives and how to name a row.
 * ------------------------------------------------------------------ */

type TableSpec = {
  /** The PostgREST table. Absent → RPC-only (see `rpcList`). */
  db?: string;
  /** Primary key column, when it is not `id` (metric_catalog is keyed by `key`). */
  idCol?: string;
  /** Candidate label columns, best first. */
  label: string[];
  /** Prefix the label with this column when present (task short_id). */
  prefix?: string;
  /** Column carrying the row's own wall domain, when it has one. */
  domain?: string;
  status?: string;
  at?: string;
  /** Extra always-true filters (polymorphic guards). */
  filter?: Record<string, string>;
  /** RPC that lists every row of this type, for RPC-only tables. */
  rpcList?: { name: string; args?: Record<string, unknown> };
  /** Build an external ↗ target from the row. */
  external?: (row: Row) => string | null;
};

export const TABLE_SPEC: Record<string, TableSpec> = {
  // Every column below was checked against live cb-main on 2026-12-18. A label
  // or `at` column that does not exist makes PostgREST reject the whole
  // select, which would show the group as an error instead of its rows.
  tasks: {
    db: "tasks",
    label: ["title"],
    prefix: "short_id",
    domain: "domain",
    status: "status",
    at: "updated_at",
  },
  work_items: {
    label: ["kind"],
    prefix: "short_id",
    status: "status",
    at: "updated_at",
    rpcList: { name: "work_items_list", args: { p_limit: 1000, p_status: null } },
  },
  approvals: { db: "approvals", label: ["title", "item_type"], status: "status", at: "created_at" },
  pull_requests: {
    // The column is `number`, not `pr_number`, and the mtime is
    // `github_updated_at` — there is no `updated_at` on this table.
    db: "github_pull_requests",
    label: ["title"],
    status: "state",
    at: "github_updated_at",
    external: (r) => (typeof r.html_url === "string" ? r.html_url : null),
  },
  comments: { db: "comments", label: ["body"], domain: "domain", status: "status", at: "created_at" },
  files: { db: "files", label: ["file_name", "family_slug"], domain: "domain", at: "created_at" },
  // Goose chat anywhere (T#######): columns per migration (earlier migration).
  goose_threads: { db: "goose_threads", label: ["title", "purpose"], domain: "domain", status: "status", at: "last_activity_at" },
  projects: { db: "projects", label: ["name"], domain: "domain", status: "status", at: "updated_at" },
  agent_runtimes: {
    label: ["name"],
    status: "runtime",
    rpcList: { name: "ops_agent_runtime_list", args: {} },
  },
  ops_jobs: {
    label: ["name"],
    status: "last_run_status",
    at: "last_run_at",
    rpcList: { name: "ops_routines_list", args: {} },
  },
  skills: { db: "skills", label: ["title", "slug"], domain: "domain", status: "status" },
  workflows: { db: "workflow_templates", label: ["name", "slug"], status: "status" },
  charters: { db: "charters", label: ["title", "slug"], status: "status" },
  // metric_catalog has NO id column: its PRIMARY KEY is (key, version), so one
  // `key` may legitimately carry several rows. `at` is what makes the host read
  // pick the newest deterministically instead of failing on "multiple rows".
  metric_catalog: { db: "metric_catalog", idCol: "key", label: ["name"], at: "updated_at" },
  // `workspace_member_list` builds each member as { user_id, email, role, … } —
  // no `id`, and no `full_name` (read from the live function body on the qa
  // branch, 2026-12-18). Without `idCol`, `rowKey` returned null for EVERY
  // member, so every users edge — the "Owner" of each desk and each task —
  // rendered empty instead of showing the person.
  //
  // The RPC sits behind `_workspace_admin_gate`, so for a non-admin caller it
  // raises 42501 and these ends degrade to empty like any other unreadable
  // relation. There is no second source for a member's email (`user_profiles`
  // carries only user_id/is_admin/team_id), so a name is never invented.
  users: {
    idCol: "user_id",
    label: ["full_name", "email"],
    status: "role",
    rpcList: { name: "workspace_member_list", args: {} },
  },
  accounts: { db: "accounts", label: ["name"], at: "updated_at" },
  contacts: { db: "contacts", label: ["full_name", "email"], at: "updated_at" },
  // deals carries no domain column — the wall is inherited from its account.
  deals: { db: "deals", label: ["name"], status: "stage", at: "updated_at" },
  campaigns: { db: "campaigns", label: ["name"], status: "status", at: "updated_at" },
  products: { db: "products", label: ["name", "sku"], status: "status" },
  icp_profiles: { db: "icp_profiles", label: ["name", "slug"], status: "status" },
  territories: { db: "territories", label: ["name", "slug"] },
  cases: { db: "cases", label: ["title"], prefix: "short_id", status: "status", at: "updated_at" },
  engagement_outcomes: {
    db: "engagement_outcomes",
    label: ["title", "description"],
    prefix: "short_id",
    status: "status",
    at: "created_at",
  },
  // activities carries no domain column either (the wall lives in metadata).
  activities: { db: "activities", label: ["summary", "type"], status: "type", at: "occurred_at" },
  marketing_assets: { db: "marketing_assets", label: ["title", "slug"], domain: "domain" },
  marketing_content_items: {
    db: "marketing_content_items",
    label: ["title", "slug"],
    status: "status",
    at: "scheduled_for",
  },
};

/** Polymorphic assignee guards — `runtime.tasks.assignee` must not match a user id. */
const EXTRA_EQ: Record<string, Record<string, string>> = {
  "runtime.tasks.assignee": { assignee_type: "agent_runtime" },
};

/**
 * Reverse ends of `rpc` edges that take a host arg, keyed by edge key.
 *
 * Such an RPC reads one way only, so the back-link is answered from a column
 * on the HOST row rather than by calling it. `guard` is the polymorphic check
 * that must hold first: a work item points home through `source_ref`, which is
 * a task id only when `source_kind` says so — it is a meeting, an account or a
 * routine on other rows.
 */
const RPC_REVERSE_HOST_COLUMN: Record<string, { column: string; guard?: [string, string] }> = {
  "task.work_items": { column: "source_ref", guard: ["source_kind", "task"] },
};

function spec(table: string): TableSpec {
  return TABLE_SPEC[table] || { db: table, label: ["name", "title"] };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * An id as a string. Not every key is a uuid: `github_pull_requests.id` is a
 * bigint and arrives as a NUMBER, which `str()` would drop — silently losing
 * every PR row.
 */
function idStr(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** First non-empty label column, with the short_id prefix when the table has one. */
export function labelFor(table: string, row: Row): string {
  const s = spec(table);
  let base: string | null = null;
  for (const col of s.label) {
    const v = str(row[col]);
    if (v) {
      base = v.length > 120 ? `${v.slice(0, 117)}…` : v;
      break;
    }
  }
  const prefix = s.prefix ? str(row[s.prefix]) : null;
  if (prefix && base) return `${prefix} · ${base}`;
  if (prefix) return prefix;
  if (base) return base;
  const id = str(row.id);
  return id ? `${table} ${id.slice(0, 8)}` : table;
}

/**
 * Tables whose drawer id is a NAME, not a uuid. `openEntity("ops_jobs", …)`
 * is called with `job.name` (JobsSettings.tsx), and `ops_routines_list` rows
 * carry no id at all — so a routine ref keys off its name or it does not
 * resolve.
 */
export const NAME_KEYED_TABLES = new Set(["ops_jobs"]);

/**
 * Hosts addressed by a STRING key rather than a uuid, so the route must not
 * demand a uuid of them.
 *
 * Name-keyed is a SUBSET of this, not the same thing: `ops_jobs` is keyed by
 * its `name`, while `metric_catalog` is keyed by `key`
 * (`cpo.product_tasks_done_weekly`). Folding metric_catalog into
 * `NAME_KEYED_TABLES` to get past the uuid check would send `rowKey` looking
 * for a `name` column that is NOT the key — the metric's display name — and
 * every metric ref would then address the wrong row. Two sets, because they
 * answer two different questions.
 */
export const STRING_KEYED_TABLES = new Set<string>([...NAME_KEYED_TABLES, "metric_catalog"]);

/**
 * Pull requests are a related TARGET, never a host: the drawer addresses them
 * as `repo#number` while the table's key is a bigint, so there is no single id
 * the reader could host them by. `PullRequestBody` closes its own dead ends
 * from the payload it already fetches.
 */
export const HOSTLESS_TABLES = new Set(["pull_requests"]);

/**
 * The id this row is addressed by — the one derivation, used by `toRef`, by
 * the host lookup, and by the RPC-only target fetch. They each had their own
 * copy and the copies disagreed (the host lookup never checked `runtime_id` or
 * a custom `idCol`), which is how a row could be found by one and missed by
 * the next.
 */
export function rowKey(table: string, row: Row): string | null {
  const s = spec(table);
  // A name-keyed row has no id to fall back to (`ops_routines_list` returns
  // none), so it keys off its own column and nothing else — never a stray
  // `runtime_id` that happens to ride along on the same row.
  if (NAME_KEYED_TABLES.has(table)) return idStr(row[s.idCol ?? "name"]);
  return idStr(row[s.idCol ?? "id"]) || idStr(row.runtime_id) || idStr(row.work_item_id);
}

export function toRef(table: string, row: Row): RelatedRef | null {
  // A pull request's DRAWER key is `repo#number` (PullRequestBody parses it
  // back out), not `github_pull_requests.id`. Handing over the bigint would
  // render a link that opens an empty drawer.
  if (table === "pull_requests") {
    const repo = str(row.repo_full_name);
    const num = idStr(row.number);
    if (!repo || !num) return null;
    return {
      table,
      id: `${repo}#${num}`,
      label: `${repo}#${num} ${str(row.title) ?? ""}`.trim(),
      status: str(row.state),
      at: str(row.github_updated_at),
      external_href: typeof row.html_url === "string" ? row.html_url : null,
    };
  }
  const id = rowKey(table, row);
  if (!id) return null;
  const s = spec(table);
  return {
    table,
    id,
    label: labelFor(table, row),
    status: s.status ? str(row[s.status]) : null,
    at: s.at ? str(row[s.at]) : null,
    external_href: s.external ? s.external(row) : null,
  };
}

/** The columns a row needs for a ref. `*` is deliberate for RPC results only. */
function selectFor(table: string): string {
  const s = spec(table);
  const cols = new Set<string>([s.idCol ?? "id"]);
  for (const c of s.label) cols.add(c);
  for (const c of [s.prefix, s.domain, s.status, s.at]) if (c) cols.add(c);
  if (table === "pull_requests") {
    cols.add("html_url");
    cols.add("repo_full_name");
    cols.add("number");
  }
  return [...cols].join(", ");
}

/* ------------------------------------------------------------------ *
 * Domain wall
 * ------------------------------------------------------------------ */

/** Drops related rows whose own domain contradicts the host's (§3). */
export function applyWall(table: string, rows: Row[], hostDomain: string | null): Row[] {
  const col = spec(table).domain;
  if (!col || !hostDomain) return rows;
  return rows.filter((r) => wallAllows(hostDomain, normDbDomain(r[col])));
}

/**
 * The ONE place a relation's rows and its count are decided (§7.3, §7.4).
 *
 * Walls the rows, drops any that cannot become a ref, and only then counts.
 * Because `count` is the length of that surviving set, the badge can never
 * exceed what "View all" renders — the failure mode when each branch returned
 * PostgREST's pre-wall `count` and sliced rows separately.
 */
export function page(
  target: string,
  rows: Row[],
  hostDomain: string | null,
  rowLimit: number,
): FetchResult {
  const kept = applyWall(target, rows, hostDomain).filter((r) => toRef(target, r) !== null);
  return { rows: kept.slice(0, rowLimit), count: kept.length };
}

/* ------------------------------------------------------------------ *
 * The executor
 * ------------------------------------------------------------------ */

type FetchResult = { rows: Row[]; count: number };

const EMPTY: FetchResult = { rows: [], count: 0 };

/** Cache of RPC list results within one request — `work_items_list` is read by
 * several relations on the same host and must not be called once per edge. */
type RpcCache = Map<string, Row[]>;

async function rpcRows(sb: Sb, cache: RpcCache, name: string, args: Record<string, unknown>): Promise<Row[]> {
  const key = `${name}:${JSON.stringify(args)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  const rows = normalizeRpc(data);
  cache.set(key, rows);
  return rows;
}

/** The keys an RPC may wrap its row array in. */
const RPC_ROW_KEYS = [
  "items",
  "rows",
  "runtimes",
  "work_items",
  "routines",
  "plane_a",
  "members",
  "prs",
];

/** First array-valued member of `obj` under one of the known row keys. */
function pickRows(obj: Record<string, unknown>): Row[] | null {
  for (const k of RPC_ROW_KEYS) {
    const v = obj[k];
    if (Array.isArray(v)) return v as Row[];
  }
  return null;
}

/**
 * RPCs return a bare array, `{ items | rows | … : [...] }`, or one of those
 * keys nested a level down.
 *
 * `cockpit_project_detail` is the nested case, and the reason every desk showed
 * zero work items: its rows live at `data.related.work_items`, not at the top
 * level (read from the live function body on the qa branch, 2026-12-18 — the
 * `related` object is the one the RPC's own comment marks PRESERVE). The same
 * payload carries `data.health.counts.work_items`, which is a NUMBER under that
 * identical name, so the descent accepts arrays ONLY — picking the count would
 * have been worse than the empty list it replaces. `related` is tried first
 * because it is the documented wrapper; the remaining objects are a fallback
 * for RPCs that nest under a different name.
 */
function normalizeRpc(data: unknown): Row[] {
  if (Array.isArray(data)) return data as Row[];
  if (!data || typeof data !== "object") return [];
  const top = data as Record<string, unknown>;
  const direct = pickRows(top);
  if (direct) return direct;
  const keys = ["related", ...Object.keys(top).filter((k) => k !== "related")];
  for (const k of keys) {
    const v = top[k];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const hit = pickRows(v as Record<string, unknown>);
      if (hit) return hit;
    }
  }
  return [];
}

/**
 * PR bindings (`task_prs_list` rows: repo_full_name + pr_number) → the real
 * `github_pull_requests` rows, so each ref carries the id the PR drawer opens
 * on. A binding with no matching PR row is dropped rather than rendered as a
 * link to nothing.
 */
async function resolvePrBindings(sb: Sb, bindings: Row[]): Promise<Row[]> {
  const numbers = [
    ...new Set(
      bindings
        .map((b) => (typeof b.pr_number === "number" ? b.pr_number : Number(b.pr_number)))
        .filter((n) => Number.isFinite(n)),
    ),
  ];
  const repos = [...new Set(bindings.map((b) => str(b.repo_full_name)).filter((v): v is string => !!v))];
  if (!numbers.length || !repos.length) return [];
  const { data, error } = await sb
    .from("github_pull_requests")
    .select(selectFor("pull_requests"))
    .in("repo_full_name", repos)
    .in("number", numbers.slice(0, 200));
  if (error) throw new Error(`pull_requests: ${error.message}`);
  const rows = (data ?? []) as unknown as Row[];
  // `.in × .in` is a cross product, so keep only the exact (repo, number) pairs.
  const wanted = new Set(bindings.map((b) => `${str(b.repo_full_name)}#${Number(b.pr_number)}`));
  // Bindings call it `pr_number`; the PR table's column is `number`.
  return rows.filter((r) => wanted.has(`${str(r.repo_full_name)}#${Number(r.number)}`));
}

/**
 * The far-end rows for a set of ids.
 *
 * `ops.*` is not exposed through PostgREST, so `agent_runtimes`, `users`,
 * `work_items` and `ops_jobs` have no `db` — and returning `[]` for them
 * silently emptied EVERY reverse edge that lands on one (an agent's desks, a
 * task's assignee / QA / reviewer, a comment's author, an approval's raiser, a
 * routine's primary and alternate agent). A missing back-link read as "not
 * linked" rather than as the bug it was. Those ends resolve off the type's own
 * list RPC instead, matched with the same `rowKey` the refs are built from.
 */
async function fetchTargetsByIds(
  sb: Sb,
  cache: RpcCache,
  table: string,
  ids: string[],
): Promise<Row[]> {
  if (!ids.length) return [];
  const s = spec(table);
  const want = new Set(ids);
  if (!s.db) {
    if (!s.rpcList) return [];
    const rows = await rpcRows(sb, cache, s.rpcList.name, s.rpcList.args ?? {});
    return rows.filter((r) => {
      const k = rowKey(table, r);
      return !!k && want.has(k);
    });
  }
  const { data, error } = await sb
    .from(s.db)
    .select(selectFor(table))
    .in(s.idCol ?? "id", ids.slice(0, COUNT_SCAN_LIMIT));
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data ?? []) as unknown as Row[];
}

/** Reads one column off the host row (reverse `fk` / `jsonb` ends). */
async function hostRow(sb: Sb, table: string, id: string, cols: string[]): Promise<Row | null> {
  const s = spec(table);
  if (!s.db) return null;
  const key = s.idCol ?? "id";
  // A custom key is not guaranteed unique — metric_catalog's PK is
  // (key, version) — so take the newest matching row instead of asking for
  // exactly one and erroring the moment a second version exists.
  let q = sb
    .from(s.db)
    .select([...new Set([key, ...(s.idCol && s.at ? [s.at] : []), ...cols])].join(", "))
    .eq(key, id);
  if (s.idCol && s.at) q = q.order(s.at, { ascending: false, nullsFirst: false });
  const { data, error } = await q.limit(1);
  if (error) throw new Error(`${table}: ${error.message}`);
  return ((data ?? []) as unknown as Row[])[0] ?? null;
}

export async function fetchRelation(
  sb: Sb,
  cache: RpcCache,
  host: { table: string; id: string; domain: string | null; row: Row | null },
  rel: ResolvedRelation,
  /** Rows to return. The panel asks for more when "View all" is pressed. */
  rowLimit: number = RELATED_ROW_LIMIT,
): Promise<FetchResult> {
  const { via, reverse, target } = rel;
  const tSpec = spec(target);

  // ---- rpc ---------------------------------------------------------
  if (via.kind === "rpc") {
    if (reverse) {
      // A host-arg RPC only reads FORWARDS: `task_work_items(p_task_id)` takes
      // a task and returns work items, so handing it the work item's own id as
      // `p_task_id` asks a question it cannot answer. The host row carries the
      // pointer home instead.
      const back = RPC_REVERSE_HOST_COLUMN[rel.key.replace(/~back$/, "")];
      if (back) {
        const cols = back.guard ? [back.column, back.guard[0]] : [back.column];
        const row = host.row ?? (await hostRow(sb, host.table, host.id, cols));
        if (!row) return EMPTY;
        if (back.guard && str(row[back.guard[0]]) !== back.guard[1]) return EMPTY;
        const parentId = idStr(row[back.column]);
        if (!parentId) return EMPTY;
        return page(target, await fetchTargetsByIds(sb, cache, target, [parentId]), host.domain, 1);
      }
      // Otherwise the host IS one of the rpc-listed rows and the far end is
      // whatever `matchField` names. The host is found by `rowKey`, because a
      // routine is keyed by NAME and has no id at all — matching only on
      // `id`/`work_item_id` never found it, so "Primary agent", "Alternate
      // agent" and "Desk" were blank on every routine.
      const listed = await rpcRows(sb, cache, via.name, spec(host.table).rpcList?.args ?? {});
      const self = listed.find((r) => rowKey(host.table, r) === host.id) ?? host.row ?? null;
      const fkId = self ? idStr(self[via.matchField]) : null;
      if (!fkId) return EMPTY;
      return page(target, await fetchTargetsByIds(sb, cache, target, [fkId]), host.domain, 1);
    }

    // Forward. A host-arg RPC is called with THAT ARG ALONE: the args the
    // target's `rpcList` carries belong to the target's own list function
    // (`work_items_list`'s p_limit/p_status), and merging them into
    // `task_work_items(p_task_id)` or `cockpit_project_detail(p_project_id)`
    // makes PostgREST reject the call outright (PGRST202).
    const args: Record<string, unknown> = via.hostArg
      ? { [via.hostArg]: host.id }
      : { ...(tSpec.rpcList?.args ?? {}) };
    const rows = await rpcRows(sb, cache, via.name, args);
    const matched = via.hostArg ? rows : rows.filter((r) => idStr(r[via.matchField]) === host.id);
    // `task_prs_list` returns BINDINGS (repo + number), not PR records, and the
    // PR drawer is keyed by `github_pull_requests.id`. Resolve them, or every
    // PR row would carry the wrong id and open nothing.
    if (target === "pull_requests") {
      return page(target, await resolvePrBindings(sb, matched), host.domain, rowLimit);
    }
    return page(target, matched, host.domain, rowLimit);
  }

  // ---- fk ----------------------------------------------------------
  if (via.kind === "fk") {
    if (reverse) {
      // Host carries the column; fetch the single parent row.
      const row = host.row ?? (await hostRow(sb, host.table, host.id, [via.column]));
      const fkId = row ? idStr(row[via.column]) : null;
      if (!fkId) return EMPTY;
      return page(target, await fetchTargetsByIds(sb, cache, target, [fkId]), host.domain, 1);
    }
    if (!tSpec.db) return EMPTY;
    let q = sb.from(tSpec.db).select(selectFor(target)).eq(via.column, host.id);
    const extra = EXTRA_EQ[rel.key.replace(/~back$/, "")];
    if (extra) for (const [k, v] of Object.entries(extra)) q = q.eq(k, v);
    if (tSpec.at) q = q.order(tSpec.at, { ascending: false, nullsFirst: false });
    const { data, error } = await q.limit(Math.max(rowLimit, COUNT_SCAN_LIMIT));
    if (error) throw new Error(`${target}: ${error.message}`);
    return page(target, (data ?? []) as unknown as Row[], host.domain, rowLimit);
  }

  // ---- join --------------------------------------------------------
  if (via.kind === "join") {
    const hostCol = reverse ? via.targetColumn : via.hostColumn;
    const farCol = reverse ? via.hostColumn : via.targetColumn;
    const { data, error } = await sb
      .from(via.table)
      .select(farCol)
      .eq(hostCol, host.id)
      .limit(COUNT_SCAN_LIMIT);
    if (error) throw new Error(`${via.table}: ${error.message}`);
    const ids = [
      ...new Set(((data ?? []) as unknown as Row[]).map((r) => idStr(r[farCol])).filter((v): v is string => !!v)),
    ];
    return page(target, await fetchTargetsByIds(sb, cache, target, ids), host.domain, rowLimit);
  }

  // ---- poly --------------------------------------------------------
  if (via.kind === "poly") {
    if (reverse) {
      // Host is the far end: find link rows pointing AT it, then the owners.
      const { data, error } = await sb
        .from(via.table)
        .select(via.hostColumn)
        .eq(via.idColumn, host.id)
        .in(via.typeColumn, via.typeValues)
        .limit(COUNT_SCAN_LIMIT);
      if (error) throw new Error(`${via.table}: ${error.message}`);
      const ids = [
        ...new Set(
          ((data ?? []) as unknown as Row[]).map((r) => idStr(r[via.hostColumn])).filter((v): v is string => !!v),
        ),
      ];
      return page(target, await fetchTargetsByIds(sb, cache, target, ids), host.domain, rowLimit);
    }
    const { data, error } = await sb
      .from(via.table)
      .select(via.idColumn)
      .eq(via.hostColumn, host.id)
      .in(via.typeColumn, via.typeValues)
      .limit(COUNT_SCAN_LIMIT);
    if (error) throw new Error(`${via.table}: ${error.message}`);
    const ids = [
      ...new Set(((data ?? []) as unknown as Row[]).map((r) => idStr(r[via.idColumn])).filter((v): v is string => !!v)),
    ];
    return page(target, await fetchTargetsByIds(sb, cache, target, ids), host.domain, rowLimit);
  }

  // ---- jsonb -------------------------------------------------------
  if (via.kind === "jsonb") {
    const col = via.path ? `${via.column}->>${via.path}` : via.column;
    if (reverse) {
      const row = host.row ?? (await hostRow(sb, host.table, host.id, [via.column]));
      const name = row ? str(via.path ? (row[via.column] as Row | null)?.[via.path] : row[via.column]) : null;
      if (!name) return EMPTY;
      if (!tSpec.db) {
        // Parent lives behind an RPC (routine). Match it by name.
        if (!tSpec.rpcList) return EMPTY;
        const rows = await rpcRows(sb, cache, tSpec.rpcList.name, tSpec.rpcList.args ?? {});
        return page(target, rows.filter((r) => str(r[via.hostField]) === name), host.domain, 1);
      }
      const { data, error } = await sb
        .from(tSpec.db)
        .select(selectFor(target))
        .eq(via.hostField, name)
        .limit(1);
      if (error) throw new Error(`${target}: ${error.message}`);
      return page(target, (data ?? []) as unknown as Row[], host.domain, 1);
    }
    // Forward: the host's NAME is what the far rows carry.
    const hostName = host.row ? str(host.row[via.hostField]) : null;
    if (!hostName || !tSpec.db) return EMPTY;
    const { data, error } = await sb
      .from(tSpec.db)
      .select(selectFor(target))
      .eq(col, hostName)
      .limit(Math.max(rowLimit, COUNT_SCAN_LIMIT));
    if (error) throw new Error(`${target}: ${error.message}`);
    return page(target, (data ?? []) as unknown as Row[], host.domain, rowLimit);
  }

  return EMPTY;
}

/* ------------------------------------------------------------------ *
 * Top level
 * ------------------------------------------------------------------ */

/** Loads the host row (for its domain + any jsonb/fk columns the edges need). */
async function loadHost(
  sb: Sb,
  cache: RpcCache,
  table: string,
  id: string,
): Promise<{ row: Row | null; domain: string | null }> {
  const s = spec(table);
  if (!s.db) {
    try {
      const rows = s.rpcList
        ? await rpcRows(sb, cache, s.rpcList.name, s.rpcList.args ?? {})
        : [];
      const row = rows.find((r) => rowKey(table, r) === id) ?? null;
      return { row, domain: row && s.domain ? normDbDomain(row[s.domain]) : null };
    } catch {
      return { row: null, domain: null };
    }
  }
  try {
    const key = s.idCol ?? "id";
    // Newest row wins on a non-unique custom key — see `hostRow`.
    let q = sb.from(s.db).select("*").eq(key, id);
    if (s.idCol && s.at) q = q.order(s.at, { ascending: false, nullsFirst: false });
    const { data } = await q.limit(1);
    const row = ((data ?? []) as unknown as Row[])[0] ?? null;
    return { row, domain: row && s.domain ? normDbDomain(row[s.domain]) : null };
  } catch {
    return { row: null, domain: null };
  }
}

/**
 * One relation, expanded. This is what "View all" asks for.
 *
 * The design (§4.2) sent "View all" to the type's LIST page with a `?rel=`
 * filter, but no list page reads that param — so the link would land on an
 * unfiltered list, which is precisely the "link to a generic list page" dead
 * end §4.1 exists to abolish, and it would break §7's "counts are true"
 * check. Expanding the group in place keeps the count honest and the rule
 * intact. Flagged in the PR body as a deliberate deviation.
 */
export async function loadOneRelation(
  sb: Sb,
  table: string,
  id: string,
  relKey: string,
  limit = 100,
): Promise<{ key: string; label: string; target: string; count: number; rows: RelatedRef[] }> {
  const rel = relationsFor(table).find((r) => r.key === relKey);
  if (!rel) throw new Error(`unknown relation: ${relKey}`);
  const cache: RpcCache = new Map();
  const { row, domain } = await loadHost(sb, cache, table, id);
  const res = await fetchRelation(
    sb,
    cache,
    { table, id, domain, row },
    rel,
    Math.min(Math.max(limit, 1), 200),
  );
  const rows = res.rows.map((r) => toRef(rel.target, r)).filter((r): r is RelatedRef => r !== null);
  return { key: rel.key, label: rel.label, target: rel.target, count: Math.max(res.count, rows.length), rows };
}

export async function loadRelated(sb: Sb, table: string, id: string): Promise<RelatedPayload> {
  const cache: RpcCache = new Map();
  const { row, domain } = await loadHost(sb, cache, table, id);
  const host = { table, id, domain, row };
  const relations = relationsFor(table);

  const settled = await Promise.all(
    relations.map(async (rel) => {
      try {
        return { rel, res: await fetchRelation(sb, cache, host, rel), error: null as string | null };
      } catch (e) {
        return { rel, res: EMPTY, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );

  const belongs_to: RelatedPayload["belongs_to"] = [];
  const notLinked: string[] = [];
  const errors: string[] = [];
  const byGroup = new Map<RelGroup, RelatedGroupPayload["sections"]>();

  for (const { rel, res, error } of settled) {
    if (error) errors.push(`${rel.key}: ${error}`);
    const refs = res.rows.map((r) => toRef(rel.target, r)).filter((r): r is RelatedRef => r !== null);
    if (rel.cardinality === "one") {
      if (refs[0]) belongs_to.push({ key: rel.key, label: rel.label, ref: refs[0] });
      else if (!error) notLinked.push(rel.label);
      continue;
    }
    if (!refs.length) {
      if (!error) notLinked.push(rel.label);
      continue;
    }
    const list = byGroup.get(rel.group) ?? [];
    list.push({
      key: rel.key,
      label: rel.label,
      target: rel.target,
      count: Math.max(res.count, refs.length),
      rows: refs,
      gap: rel.gap,
    });
    byGroup.set(rel.group, list);
  }

  const groups: RelatedGroupPayload[] = REL_GROUPS.map((g) => ({
    key: g,
    label: REL_GROUP_LABEL[g],
    sections: (byGroup.get(g) ?? []).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  })).filter((g) => g.sections.length > 0);

  return {
    ok: true,
    table,
    id,
    domain,
    belongs_to,
    groups,
    not_linked: [...new Set(notLinked)].sort(),
    errors,
  };
}
