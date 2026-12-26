/**
 * Shared entity match path: `search_entities_resolve` RPC + CRM pivots + optional search-to-link.
 * Used by MCP `entity_match_search` and Edge `search` (entity_lookup).
 * Search-to-link (logs + pgmq `link` jobs) lives here with entity resolution.
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  collapseOnCanonicalRecord,
  type ContactIdentity,
  type MatchedVia,
  type ResolvedCandidate,
  resolveCanonicalRecordId,
} from "./contactCanonicalCollapse.ts";

// --- Search-to-link (enrichment `link` jobs, `search_logs`; was `_shared/searchSignal.ts`)

export const CHUNK_LINK_CONF = 0.85;
/** Enqueue `link` jobs only for entity sim / chunk-entity conf at or above this (handleLink still applies its own match logic). */
export const ENTITY_SIM_LINK_ENQUEUE = 0.85;
const COOLDOWN_MS = 60 * 60 * 1000;
const LINK_PRIORITY = 7;
const SIGNAL_SEARCH_RESOLVE = "search_resolve";

let _SVC: SupabaseClient | null = null;

/** Service client for log + enqueue; lazy singleton. */
export function getServiceRoleClientForSearchSignal(): SupabaseClient {
  if (_SVC) return _SVC;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("entityMatchSearch: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }
  _SVC = createClient(url, key, { auth: { persistSession: false } });
  return _SVC;
}

export type SearchToLinkTool = "entity_match_search" | "rag_search" | "search";

export type LogSearchAndEnqueueOptions = {
  userId: string;
  teamId: string | null;
  tool: SearchToLinkTool;
  query: string;
  matchCount: number;
  resultCount: number;
  durationMs: number;
  offsetVal?: number | null;
  sourceTables?: string[] | null;
  llmCalls?: number | null;
  mode?: string | null;
  routerJson?: unknown;
  /** Distinct entity ids to persist on search_logs.entity_ids_resolved */
  entityIdsResolved: string[];
  /**
   * Candidates for link jobs (e.g. sim or chunk-entity conf already >= threshold).
   * Deduplication, map check, campaign skip, and cooldown are applied here.
   */
  unlinkedForLink: string[];
  ownerUserId: string;
  logTag?: string;
};

async function loadCooldownEntityIds(
  sb: SupabaseClient,
  candidate: string[],
): Promise<Set<string>> {
  if (!candidate.length) return new Set();
  const since = new Date(Date.now() - COOLDOWN_MS).toISOString();
  const cset = new Set(candidate);
  const { data, error } = await sb
    .from("search_logs")
    .select("entity_ids_resolved, link_jobs_enqueued")
    .gte("created_at", since)
    .gt("link_jobs_enqueued", 0);
  if (error) {
    console.error("[entityMatchToLink] cooldown read", error.message);
    return new Set();
  }
  const hot = new Set<string>();
  for (const row of data ?? []) {
    const n = (row as { link_jobs_enqueued?: number | null }).link_jobs_enqueued ?? 0;
    if (n <= 0) continue;
    const arr = (row as { entity_ids_resolved: string[] | null }).entity_ids_resolved;
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      if (typeof e === "string" && e.length && cset.has(e)) hot.add(e);
    }
  }
  return hot;
}

/**
 * Chunk→entity direct links removed. Entities are resolved via search_entities.record_id only.
 */
export async function collectEntityIdsFromRagChunkIds(
  _sb: SupabaseClient,
  _chunkIds: string[],
  _logTag?: string,
): Promise<string[]> {
  return [];
}

type FilterResult = { toEnqueue: string[]; skippedCooldown: string[]; skippedMap: string[]; skippedCampaign: string[] };

export async function filterUnlinkedForLinkJobs(
  sb: SupabaseClient,
  unlinked: string[],
  _ownerUserId: string,
  logTag?: string,
): Promise<FilterResult> {
  const skippedCooldown: string[] = [];
  const skippedMap: string[] = [];
  const skippedCampaign: string[] = [];
  if (!unlinked.length) {
    return { toEnqueue: [], skippedCooldown, skippedMap, skippedCampaign };
  }
  const uniq = [...new Set(unlinked.map((s) => String(s).trim()).filter(Boolean))];
  if (!uniq.length) {
    return { toEnqueue: [], skippedCooldown, skippedMap, skippedCampaign };
  }

  const { data: campRows, error: campErr } = await sb
    .from("search_entities")
    .select("id, entity_type")
    .in("id", uniq);
  if (campErr) {
    console.error(`[entityMatchToLink] ${logTag ?? "filter"} search_entities`, campErr.message);
  }
  const campaignSet = new Set<string>();
  for (const r of campRows ?? []) {
    if (String((r as { entity_type?: string }).entity_type).toLowerCase() === "campaign") {
      campaignSet.add(String((r as { id: string }).id));
    }
  }
  const afterCamp = uniq.filter((id) => {
    if (campaignSet.has(id)) {
      skippedCampaign.push(id);
      return false;
    }
    return true;
  });

  // Promoted entities (have record_id) are already linked — skip re-enqueue
  const [promotedRes, cooldown] = await Promise.all([
    sb.from("search_entities").select("id").in("id", afterCamp).eq("status", "promoted").not("record_id", "is", null),
    loadCooldownEntityIds(sb, afterCamp),
  ]);
  if (promotedRes.error) {
    console.error(`[entityMatchToLink] ${logTag ?? "filter"} search_entities promoted`, promotedRes.error.message);
  }
  const bridged = new Set<string>();
  for (const r of promotedRes.data ?? []) {
    bridged.add(String((r as { id: string }).id));
  }

  const toEnqueue: string[] = [];
  for (const id of afterCamp) {
    if (bridged.has(id)) {
      skippedMap.push(id);
      continue;
    }
    if (cooldown.has(id)) {
      skippedCooldown.push(id);
      continue;
    }
    toEnqueue.push(id);
  }
  return { toEnqueue, skippedCooldown, skippedMap, skippedCampaign };
}

async function enqueueLinkJobs(
  sb: SupabaseClient,
  entityIds: string[],
  ownerUserId: string,
  logTag: string,
): Promise<number> {
  let n = 0;
  for (const entityId of entityIds) {
    const { error } = await sb.rpc("enrichment_jobs_send", {
      p_message: {
        kind: "link",
        entity_id: entityId,
        owner_user_id: ownerUserId,
        priority: LINK_PRIORITY,
        signal: SIGNAL_SEARCH_RESOLVE,
      },
    });
    if (error) {
      console.error(
        `[entityMatchToLink] ${logTag} enrichment_jobs_send`,
        error.message,
        { entityId },
      );
      continue;
    }
    n++;
  }
  return n;
}

/**
 * Insert search_logs + link jobs (service_role). No throw to callers — fire-and-forget safe.
 */
export async function logSearchAndEnqueueLinks(
  sb: SupabaseClient,
  opts: LogSearchAndEnqueueOptions,
): Promise<void> {
  const tag = opts.logTag ?? "logSearchToLink";
  if (!opts.ownerUserId) {
    console.info(`[entityMatchToLink] ${tag} skip: no ownerUserId`);
    return;
  }
  if (!opts.userId) {
    console.info(`[entityMatchToLink] ${tag} skip: no userId`);
    return;
  }
  const resolvedIds = [
    ...new Set(opts.entityIdsResolved.map((s) => String(s).trim()).filter(Boolean)),
  ];
  try {
    const { toEnqueue, skippedCooldown, skippedMap, skippedCampaign } = await filterUnlinkedForLinkJobs(
      sb,
      opts.unlinkedForLink,
      opts.ownerUserId,
      tag,
    );
    if (skippedCooldown.length || skippedMap.length || skippedCampaign.length) {
      console.info(
        `[entityMatchToLink] ${tag} filter: enqueue=${toEnqueue.length} cool=${skippedCooldown.length} map=${skippedMap.length} camp=${skippedCampaign.length}`,
      );
    }
    const linkJobs = await enqueueLinkJobs(
      sb,
      toEnqueue,
      opts.ownerUserId,
      tag,
    );
    const { error: le } = await sb.from("search_logs").insert({
      user_id: opts.userId,
      team_id: opts.teamId,
      query: opts.query,
      match_count: opts.matchCount,
      offset_val: opts.offsetVal ?? 0,
      source_tables: opts.sourceTables ?? null,
      result_count: opts.resultCount,
      duration_ms: opts.durationMs,
      llm_calls: opts.llmCalls ?? null,
      mode: opts.mode ?? null,
      router_json: opts.routerJson ?? null,
      tool: opts.tool,
      entity_ids_resolved: resolvedIds.length ? resolvedIds : null,
      link_jobs_enqueued: linkJobs,
    });
    if (le) {
      console.error(`[entityMatchToLink] ${tag} search_logs`, le.message);
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(`[entityMatchToLink] ${tag} unhandled`, m);
  }
}

/**
 * fire-and-forget: log + enqueue, never block response; errors are logged
 */
export function voidLogSearchAndEnqueueLinks(
  sb: SupabaseClient,
  opts: LogSearchAndEnqueueOptions,
): void {
  void logSearchAndEnqueueLinks(sb, opts).catch((e) => {
    const m = e instanceof Error ? e.message : String(e);
    console.error(`[entityMatchToLink] voidLogSearchAndEnqueueLinks`, m);
  });
}

// --- Entity match RPC + pivots

export const ENTITY_RESOLVE_LIMIT_EDGE = 5;

export type EntityResolveRow = {
  id: string;
  entity_type: string;
  canonical_name: string;
  aliases: string[] | null;
  similarity: number;
  /**
   * Phase 3 (contact canonical rollup §4.5). Optional on the type because an
   * Edge deploy can briefly precede the migration that adds them; the collapse
   * falls back to the contact row's own canonical_contact_id in that window.
   */
  record_table?: string | null;
  record_id?: string | null;
  canonical_record_id?: string | null;
  matched_via_sub?: boolean | null;
  lane?: string | null;
};

export type MatchedEntity = {
  entity_id: string;
  entity_type: string;
  canonical_name: string;
  similarity: number;
  record_table: string | null;
  record_id: string | null;
  summary: string | null;
  /** 'exact' | 'vector' — the lane that produced the surviving hit (Phase 3). */
  lane?: string | null;
  /** True when the row that matched was a sub identity of this person. */
  matched_via_sub?: boolean | null;
  /** Present only when a sub matched: which address routed us to this person. */
  matched_via?: MatchedVia;
  /** Task lane only. entity_id is the task uuid, not a search_entities id. */
  task_short_id?: string | null;
  task_status?: string | null;
  project_id?: string | null;
  matched_on?: string | null;
};

function twoLineSummary(text: string | null | undefined, maxLen = 280): string | null {
  if (text == null) return null;
  const t = String(text).trim().replace(/\s+/g, " ");
  if (!t) return null;
  return t.length > maxLen ? `${t.slice(0, maxLen)}…` : t;
}

export async function searchEntitiesResolve(
  sb: SupabaseClient,
  params: {
    name: string;
    nameEmbedding: number[];
    limit: number;
    patOwnerUserId: string | null;
  },
): Promise<{ data: EntityResolveRow[]; error: Error | null }> {
  const rpcArgs: Record<string, unknown> = {
    p_name: params.name,
    p_name_embedding: params.nameEmbedding,
    p_limit: params.limit,
  };
  if (params.patOwnerUserId) rpcArgs.p_owner_user_id = params.patOwnerUserId;
  const { data, error } = await sb.rpc("search_entities_resolve", rpcArgs);
  if (error) return { data: [], error: error as Error };
  return { data: (data ?? []) as EntityResolveRow[], error: null };
}

/**
 * After RPC: filter by type, load contact/account/campaign rows, run search-to-link for MCP-style owner context.
 */
export async function buildEntityMatchResults(
  sb: SupabaseClient,
  rawRows: EntityResolveRow[],
  opts: {
    query: string;
    typeFilter: string[];
    matchCount: number;
    requestStartedMs: number;
    serviceSb: SupabaseClient;
    patOwnerUserId: string | null;
    authUserId: string | null;
  },
): Promise<{ entities: MatchedEntity[]; rows: EntityResolveRow[] }> {
  let rows = rawRows;
  if (opts.typeFilter.length) {
    rows = rows.filter((r) => opts.typeFilter.includes(String(r.entity_type).toLowerCase()));
  }
  if (rows.length === 0) return { entities: [], rows: [] };

  const ids = rows.map((r) => r.id);

  // Load record_table/record_id directly from search_entities (single source of truth)
  const [{ data: seRows }, { data: campRows }] = await Promise.all([
    sb.from("search_entities").select("id, record_table, record_id").in("id", ids),
    sb.from("search_entities").select("id, properties").eq("entity_type", "campaign").in("id", ids),
  ]);

  const recordByEntity = new Map<string, { record_table: string | null; record_id: string | null }>();
  for (const r of seRows ?? []) {
    recordByEntity.set(String((r as { id: string }).id), {
      record_table: (r as { record_table: string | null }).record_table ?? null,
      record_id: (r as { record_id: string | null }).record_id ?? null,
    });
  }
  const campaignIdByEntity = new Map<string, string>();
  for (const r of campRows ?? []) {
    const props = (r as { id: string; properties?: Record<string, unknown> }).properties ?? {};
    const cid = props.campaign_id != null ? String(props.campaign_id) : "";
    if (cid) campaignIdByEntity.set(String((r as { id: string }).id), cid);
  }

  /** record_table/record_id, preferring the RPC's own columns (Phase 3) over the pivot query. */
  const recordFor = (r: EntityResolveRow): { record_table: string | null; record_id: string | null } => {
    const fallback = recordByEntity.get(r.id) ?? { record_table: null, record_id: null };
    return {
      record_table: r.record_table ?? fallback.record_table,
      record_id: r.record_id ?? fallback.record_id,
    };
  };

  // Collect CRM record ids for summary fetch. For contacts this must include the
  // MASTER of every hit as well as the hit itself (Phase 3 §4.5): a search that
  // matched a sub is answered with the master's name and summary, so the master
  // row has to be loaded even when nothing matched it directly.
  const contactIds = [...new Set(
    rows.flatMap((r) => {
      const rec = recordFor(r);
      if (rec.record_table !== "contacts" || !rec.record_id) return [];
      const ids = [String(rec.record_id)];
      if (r.canonical_record_id) ids.push(String(r.canonical_record_id));
      return ids;
    }),
  )];
  const accountIds = [...new Set(
    (seRows ?? []).filter((r) => (r as { record_table?: string }).record_table === "accounts" && (r as { record_id?: string }).record_id)
      .map((r) => String((r as { record_id: string }).record_id)),
  )];
  const campaignIds = [...new Set([...campaignIdByEntity.values()])];

  type ContactRow = ContactIdentity;
  const CONTACT_COLS = "id, summary, full_name, email, canonical_contact_id, canonical_link_kind";
  let contacts: ContactRow[] = [];
  if (contactIds.length) {
    const { data, error } = await sb.from("contacts").select(CONTACT_COLS).in("id", contactIds);
    if (error) throw error;
    contacts = (data ?? []) as ContactRow[];
  }
  // Deploy-window fallback: if the RPC did not return canonical_record_id (Edge
  // live before the Phase 3 migration applied), the master is only discoverable
  // from the sub's own canonical_contact_id — fetch any master we now know about
  // but have not loaded, so the collapsed result is still named for the person.
  const missingMasters = [...new Set(
    contacts
      .map((c) => c.canonical_contact_id)
      .filter((id): id is string => !!id && !contactIds.includes(id)),
  )];
  if (missingMasters.length) {
    const { data, error } = await sb.from("contacts").select(CONTACT_COLS).in("id", missingMasters);
    if (error) throw error;
    contacts = contacts.concat((data ?? []) as ContactRow[]);
  }
  let accounts: { id: string; summary: string | null }[] = [];
  if (accountIds.length) {
    const { data, error } = await sb.from("accounts").select("id, summary").in("id", accountIds);
    if (error) throw error;
    accounts = (data ?? []) as { id: string; summary: string | null }[];
  }
  let campaigns: { id: string; name: string; description: string | null; goal: string | null }[] = [];
  if (campaignIds.length) {
    const { data, error } = await sb.from("campaigns").select("id, name, description, goal").in("id", campaignIds);
    if (error) throw error;
    campaigns = (data ?? []) as { id: string; name: string; description: string | null; goal: string | null }[];
  }

  const contactSummary = new Map<string, string | null>();
  const contactsById = new Map<string, ContactIdentity>();
  for (const c of contacts) {
    contactSummary.set(c.id, twoLineSummary(c.summary));
    contactsById.set(c.id, { ...c, summary: twoLineSummary(c.summary) });
  }
  const accountSummary = new Map<string, string | null>();
  for (const a of accounts) accountSummary.set(a.id, twoLineSummary(a.summary));
  const campaignSummary = new Map<string, string | null>();
  for (const c of campaigns) {
    const parts = [c.name, twoLineSummary(c.description) ?? twoLineSummary(c.goal)].filter(Boolean);
    campaignSummary.set(c.id, parts.length ? twoLineSummary(parts.join(" — ")) : null);
  }

  const candidates: ResolvedCandidate[] = rows.map((r) => {
    const rec = recordFor(r);
    let record_table = rec.record_table;
    let record_id = rec.record_id;
    let summary: string | null = null;

    if (String(r.entity_type).toLowerCase() === "campaign") {
      const campId = campaignIdByEntity.get(r.id);
      if (campId) { record_table = "campaigns"; record_id = campId; summary = campaignSummary.get(campId) ?? null; }
    } else if (record_id) {
      if (record_table === "contacts") summary = contactSummary.get(record_id) ?? null;
      else if (record_table === "accounts") summary = accountSummary.get(record_id) ?? null;
    }

    const candidate: ResolvedCandidate = {
      entity_id: r.id,
      entity_type: r.entity_type,
      canonical_name: r.canonical_name,
      similarity: r.similarity,
      record_table,
      record_id,
      summary,
      lane: r.lane ?? null,
      canonical_record_id: r.canonical_record_id ?? null,
      matched_via_sub: r.matched_via_sub ?? null,
    };
    // Deploy-window fallback (see resolveCanonicalRecordId): fill the master
    // from the contact row when the RPC did not supply it.
    candidate.canonical_record_id = resolveCanonicalRecordId(candidate, contactsById);
    return candidate;
  });

  // §4.5 / D-the operator-1: ONE result per person, not one per address. Sub rows stay in
  // the index (D8) — they are folded here, at display time, never filtered out
  // of the candidate set. The query scopes the tie-break: a sub whose own
  // address IS the query wins the matched_via slot; a name tie stays with the
  // master, unannotated.
  const entities: MatchedEntity[] = collapseOnCanonicalRecord(candidates, contactsById, opts.query);

  const owner = opts.patOwnerUserId ?? opts.authUserId;
  if (owner) {
    const entityIdsResolved = entities.map((e) => e.entity_id);
    const ufl = entities
      .filter(
        (e) =>
          e.similarity >= ENTITY_SIM_LINK_ENQUEUE &&
          e.record_id == null &&
          String(e.entity_type).toLowerCase() !== "campaign",
      )
      .map((e) => e.entity_id);
    void voidLogSearchAndEnqueueLinks(opts.serviceSb, {
      userId: owner,
      teamId: null,
      tool: "entity_match_search",
      query: opts.query,
      matchCount: opts.matchCount,
      resultCount: entities.length,
      durationMs: Date.now() - opts.requestStartedMs,
      entityIdsResolved,
      unlinkedForLink: ufl,
      ownerUserId: owner,
      logTag: "mcp.entity_match_search",
    });
  }

  return { entities, rows };
}
