import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { GROK_MODEL_FAST, grokChatJson } from "./grokClient.ts";
import {
  collectEntityIdsFromRagChunkIds,
  ENTITY_RESOLVE_LIMIT_EDGE,
  ENTITY_SIM_LINK_ENQUEUE,
  getServiceRoleClientForSearchSignal,
  searchEntitiesResolve,
  voidLogSearchAndEnqueueLinks,
} from "./entityMatchSearch.ts";

const ROUTER_SYSTEM = `Classify a search query for a CRM+email knowledge base. Output JSON only.
Schema: {
  "intent": "entity_lookup" | "hybrid" | "deal_lookup" | "project_lookup",
  "entity_types": string[],
  "primary_label": string | null,
  "domain_name": string | null,
  "deal_name": string | null,
  "project_name": string | null,
  "search_terms": string,
  "confidence": number
}
Intent rules:
- "entity_lookup": looking up a person or company (names, "who is X", "what do we know about X").
- "deal_lookup": looking for information about a specific deal or pipeline item.
- "project_lookup": looking for info about a specific project.
- "hybrid": general topics, questions, multi-topic.
- "primary_label": best single name to look up for entity_lookup; else null.
- "domain_name": if query clearly belongs to a domain (e.g. "home stuff", "work emails from lumen"). null otherwise.
- "deal_name": if a deal name is mentioned. null otherwise.
- "project_name": if a project name is mentioned. null otherwise.
- "search_terms": core keywords for RAG search.
- "entity_types": subset of ["contact","account","campaign"] for entity_lookup.
- "confidence": [0,1].`;

const RPC_TIMEOUT_MS = 30_000;
const EMBED_RETRIES = 1;
const ROUTER_CONF_THRESHOLD = 0.7;
const MAX_LLM_CALLS = 6;
const MAX_MATCH_COUNT = 50;

export type IntentRouterResult = {
  intent: "entity_lookup" | "hybrid" | "deal_lookup" | "project_lookup";
  entity_types: string[];
  primary_label: string | null;
  domain_id: string | null;
  deal_id: string | null;
  project_id: string | null;
  search_terms: string;
  confidence: number;
};

export type ScopedSearchRequest = {
  query: string;
  match_count: number;
  offset: number;
  source_tables: string[] | null;
  since: string | null;
  until?: string | null;
  skip_router: boolean;
  owner_user_id: string;
  team_id: string | null;
  explicit_domain_name?: string | null;
  explicit_deal_name?: string | null;
  explicit_project_name?: string | null;
};

export type ScopedSearchResult = {
  mode: string;
  query: string;
  router: IntentRouterResult | null;
  router_error: string | null;
  resolved_entity: {
    id: string;
    entity_type: string;
    canonical_name: string;
    aliases: string[];
    similarity: number;
  } | null;
  count: number;
  offset: number;
  results: unknown[];
  llm_calls: number;
};

type ChunkResult = {
  chunk_id: string;
  rrf_score: number;
  content: string;
  metadata: Record<string, unknown>;
};

type EntityRow = {
  id: string;
  entity_type: string;
  canonical_name: string;
  aliases: string[];
  similarity: number;
};

type LlmRouterRaw = {
  intent?: string;
  entity_types?: unknown;
  primary_label?: string | null;
  domain_name?: string | null;
  deal_name?: string | null;
  project_name?: string | null;
  search_terms?: string;
  confidence?: number;
};

type DimScope = { domainId: string | null; dealId: string | null; projectId: string | null };

function rpcWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`RPC timeout after ${ms}ms`)), ms)
    ),
  ]);
}

function defaultRouter(query: string): IntentRouterResult {
  return {
    intent: "hybrid",
    entity_types: [],
    primary_label: null,
    domain_id: null,
    deal_id: null,
    project_id: null,
    search_terms: query,
    confidence: 0,
  };
}

function scopeFromRouter(r: IntentRouterResult): DimScope {
  return {
    domainId: r.domain_id,
    dealId: r.deal_id,
    projectId: r.project_id,
  };
}

function hasAnyScope(s: DimScope): boolean {
  return !!(s.domainId || s.dealId || s.projectId);
}

async function resolveNameToId(
  sb: SupabaseClient,
  ownerUserId: string,
  table: "custom_domains" | "deals" | "projects",
  name: string | null,
): Promise<string | null> {
  const n = (name ?? "").trim();
  if (!n) return null;
  const { data, error } = await sb
    .from(table)
    .select("id")
    .eq("owner_user_id", ownerUserId)
    .ilike("name", n)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(`[scopedSearch] resolveNameToId ${table}`, error.message);
    return null;
  }
  return data && (data as { id: string }).id ? String((data as { id: string }).id) : null;
}

async function mergeExplicitDimensions(
  sb: SupabaseClient,
  ownerUserId: string,
  base: IntentRouterResult,
  req: ScopedSearchRequest,
): Promise<IntentRouterResult> {
  const out = { ...base };
  const d = (req.explicit_domain_name ?? "").trim();
  const deal = (req.explicit_deal_name ?? "").trim();
  const proj = (req.explicit_project_name ?? "").trim();
  if (d) {
    const id = await resolveNameToId(sb, ownerUserId, "custom_domains", d);
    if (id) out.domain_id = id;
  }
  if (deal) {
    const id = await resolveNameToId(sb, ownerUserId, "deals", deal);
    if (id) out.deal_id = id;
  }
  if (proj) {
    const id = await resolveNameToId(sb, ownerUserId, "projects", proj);
    if (id) out.project_id = id;
  }
  return out;
}

async function resolveRouterFromLlm(
  sb: SupabaseClient,
  ownerUserId: string,
  query: string,
): Promise<{ data: IntentRouterResult; error: string | null; llm_calls: number }> {
  let llm_calls = 0;
  try {
    const raw = await grokChatJson(ROUTER_SYSTEM, `User search query:\n${query}`, {
      max_tokens: 500,
      model: GROK_MODEL_FAST,
    });
    llm_calls = 1;
    const p = JSON.parse(raw) as LlmRouterRaw;
    let intent = p.intent;
    if (
      intent !== "entity_lookup" && intent !== "hybrid" && intent !== "deal_lookup" &&
      intent !== "project_lookup"
    ) {
      intent = "hybrid";
    }
    const entity_types = Array.isArray(p.entity_types)
      ? (p.entity_types as string[]).filter(
        (t) => t === "contact" || t === "account" || t === "campaign",
      )
      : [];
    const st = typeof p.search_terms === "string" && p.search_terms.trim().length
      ? p.search_terms.trim()
      : query;
    const domain_id = await resolveNameToId(sb, ownerUserId, "custom_domains", p.domain_name ?? null);
    const deal_id = await resolveNameToId(sb, ownerUserId, "deals", p.deal_name ?? null);
    const project_id = await resolveNameToId(sb, ownerUserId, "projects", p.project_name ?? null);
    const data: IntentRouterResult = {
      intent: intent as IntentRouterResult["intent"],
      entity_types,
      primary_label: typeof p.primary_label === "string" && p.primary_label.trim()
        ? p.primary_label.trim()
        : null,
      domain_id,
      deal_id,
      project_id,
      search_terms: st,
      confidence: typeof p.confidence === "number" && Number.isFinite(p.confidence) ? p.confidence : 0.5,
    };
    return { data, error: null, llm_calls };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { data: defaultRouter(query), error: m, llm_calls: 1 };
  }
}

async function postFilterChunkRows(
  sb: SupabaseClient,
  rows: ChunkResult[],
  scope: DimScope,
): Promise<ChunkResult[]> {
  if (!hasAnyScope(scope) || !rows.length) return rows;
  const ids = rows.map((r) => r.chunk_id);
  const { data: rc, error: rErr } = await sb
    .from("rag_chunks")
    .select("id, source_table, source_id")
    .in("id", ids);
  if (rErr) {
    console.error("[scopedSearch] postFilter rag_chunks", rErr.message);
    return rows;
  }
  type Rc = { id: string; source_table: string; source_id: string | null };
  const rcs = (rc ?? []) as Rc[];
  const byChunk = new Map(rcs.map((c) => [String(c.id), c]));
  const actIds = [...new Set(
    rcs
      .filter((c) => c.source_table === "activities" && c.source_id)
      .map((c) => String(c.source_id)),
  )];
  if (!actIds.length) return rows;

  const { data: acts, error: aErr } = await sb
    .from("activities")
    .select("id, domain_id, deal_id, project_id")
    .in("id", actIds);
  if (aErr) {
    console.error("[scopedSearch] postFilter activities", aErr.message);
    return rows;
  }
  const actMap = new Map(
    (acts ?? []).map((a) => [String((a as { id: string }).id), a as {
      id: string;
      domain_id: string | null;
      deal_id: string | null;
      project_id: string | null;
    }]),
  );

  const activityPasses = (a: {
    domain_id: string | null;
    deal_id: string | null;
    project_id: string | null;
  }): boolean => {
    if (scope.domainId && a.domain_id != null && a.domain_id !== scope.domainId) return false;
    if (scope.dealId && a.deal_id != null && a.deal_id !== scope.dealId) return false;
    if (scope.projectId && a.project_id != null && a.project_id !== scope.projectId) return false;
    return true;
  };

  return rows.filter((row) => {
    const c = byChunk.get(row.chunk_id);
    if (!c || c.source_table !== "activities") return true;
    const a = actMap.get(String(c.source_id));
    if (!a) return true;
    return activityPasses(a);
  });
}

type MergedEntityRow = {
  chunk_id: string;
  confidence: number;
  source: string;
  content: string;
  metadata: Record<string, unknown>;
  source_updated_at: string | null;
};

function voidLogSearchToLink(
  p: {
    userId: string;
    teamId: string | null;
    query: string;
    matchCount: number;
    resultCount: number;
    durationMs: number;
    offset: number;
    sourceTables: string[] | null;
    llmCalls: number;
    mode: string;
    router: IntentRouterResult | null;
    hybridChunkIds: string[];
    bestEntity: EntityRow | null;
    logTag: string;
  },
): void {
  const sb = getServiceRoleClientForSearchSignal();
  void (async () => {
    try {
      if (p.bestEntity) {
        const eids = await collectEntityIdsFromRagChunkIds(
          sb,
          p.hybridChunkIds,
          p.logTag,
        );
        const entityIdsResolved = [...new Set([p.bestEntity.id, ...eids])];
        const ufl: string[] = [...eids];
        if (p.bestEntity.similarity >= ENTITY_SIM_LINK_ENQUEUE) ufl.push(p.bestEntity.id);
        voidLogSearchAndEnqueueLinks(sb, {
          userId: p.userId,
          teamId: p.teamId,
          tool: "search",
          query: p.query,
          matchCount: p.matchCount,
          resultCount: p.resultCount,
          durationMs: p.durationMs,
          offsetVal: p.offset,
          sourceTables: p.sourceTables,
          llmCalls: p.llmCalls,
          mode: p.mode,
          routerJson: p.router,
          entityIdsResolved,
          unlinkedForLink: ufl,
          ownerUserId: p.userId,
          logTag: p.logTag,
        });
        return;
      }
      const eids = await collectEntityIdsFromRagChunkIds(
        sb,
        p.hybridChunkIds,
        p.logTag,
      );
      voidLogSearchAndEnqueueLinks(sb, {
        userId: p.userId,
        teamId: p.teamId,
        tool: "search",
        query: p.query,
        matchCount: p.matchCount,
        resultCount: p.resultCount,
        durationMs: p.durationMs,
        offsetVal: p.offset,
        sourceTables: p.sourceTables,
        llmCalls: p.llmCalls,
        mode: p.mode,
        routerJson: p.router,
        entityIdsResolved: eids,
        unlinkedForLink: eids,
        ownerUserId: p.userId,
        logTag: p.logTag,
      });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      console.error(`[scopedSearch] ${p.logTag} search_to_link`, m);
    }
  })();
}

export async function runScopedSearch(
  sb: SupabaseClient,
  _serviceSb: SupabaseClient,
  req: ScopedSearchRequest,
  embedFn: (text: string) => Promise<number[]>,
): Promise<ScopedSearchResult> {
  void _serviceSb; // API parity with HTTP/MCP; search-to-link uses getServiceRoleClientForSearchSignal
  const t0 = Date.now();
  const logTag = crypto.randomUUID();
  const requestId = logTag;
  if (!req.owner_user_id) {
    throw new Error("owner_user_id required");
  }

  const query = (req.query ?? "").trim();
  if (!query) throw new Error("query string required");
  const matchCount = Math.min(Math.max(req.match_count ?? 20, 1), MAX_MATCH_COUNT);
  const offset = Math.max(req.offset ?? 0, 0);
  const sourceTables = req.source_tables?.length ? req.source_tables : null;
  const since = req.since ? new Date(req.since).toISOString() : null;
  const until = req.until ? new Date(req.until).toISOString() : null;
  const teamId = req.team_id;
  const userId = req.owner_user_id;

  let llmCalls = 0;
  let routerError: string | null = null;
  let router: IntentRouterResult;
  let preQueryEmbedding: number[] = [];

  try {
    if (req.skip_router) {
      const router0 = defaultRouter(query);
      const [rMerged, preEmb] = await Promise.all([
        mergeExplicitDimensions(sb, userId, router0, req),
        embedWithRetry(embedFn, query),
      ]);
      router = rMerged;
      preQueryEmbedding = preEmb;
    } else {
      const [r, preEmb] = await Promise.all([
        resolveRouterFromLlm(sb, userId, query),
        embedWithRetry(embedFn, query),
      ]);
      llmCalls += r.llm_calls;
      routerError = r.error;
      preQueryEmbedding = preEmb;
      router = await mergeExplicitDimensions(sb, userId, r.data, req);
    }

    const scope = scopeFromRouter(router);
    const hasScope = hasAnyScope(scope);
    const overFetchN = hasScope
      ? Math.min(200, Math.max(offset + matchCount, (offset + matchCount) * 4))
      : offset + matchCount;
    const rpcMatchCount = overFetchN;

    const qText = (router.search_terms?.trim()) || query;
    const hybridEmbedding = async (qt: string): Promise<number[]> =>
      qt === query ? preQueryEmbedding : await embedWithRetry(embedFn, qt);

    // --- deal_lookup / project_lookup (RAG + post-filter) ---
    if (router.intent === "deal_lookup" && router.deal_id) {
      const sc: DimScope = { domainId: scope.domainId, dealId: router.deal_id, projectId: scope.projectId };
      const embedding = await hybridEmbedding(qText);
      const { data, error: rpcErr } = await rpcWithTimeout(
        sb.rpc("rag_hybrid_search_rrf", {
          query_text: qText,
          query_embedding: embedding,
          match_count: rpcMatchCount,
          p_source_tables: sourceTables,
          p_owner_user_id: userId,
          p_team_id: teamId,
          p_since: since,
          p_until: until,
        }),
        RPC_TIMEOUT_MS,
      );
      if (rpcErr) throw rpcErr;
      const rows = (data ?? []) as ChunkResult[];
      const filtered = await postFilterChunkRows(sb, rows, sc);
      const page = filtered.slice(offset, offset + matchCount);
      const hybridPage = page.map((r) => ({ ...r, source: "hybrid" as const }));
      const durationMs = Date.now() - t0;
      voidLogSearchToLink({
        userId,
        teamId,
        query,
        matchCount,
        resultCount: hybridPage.length,
        durationMs,
        offset,
        sourceTables,
        llmCalls,
        mode: "deal_lookup",
        router,
        hybridChunkIds: filtered.map((r) => r.chunk_id),
        bestEntity: null,
        logTag: requestId,
      });
      return {
        mode: "deal_lookup",
        query,
        router,
        router_error: routerError,
        resolved_entity: null,
        count: hybridPage.length,
        offset,
        results: hybridPage,
        llm_calls: llmCalls,
      };
    }
    if (router.intent === "project_lookup" && router.project_id) {
      const sc: DimScope = { domainId: scope.domainId, dealId: scope.dealId, projectId: router.project_id };
      const embedding = await hybridEmbedding(qText);
      const { data, error: rpcErr } = await rpcWithTimeout(
        sb.rpc("rag_hybrid_search_rrf", {
          query_text: qText,
          query_embedding: embedding,
          match_count: rpcMatchCount,
          p_source_tables: sourceTables,
          p_owner_user_id: userId,
          p_team_id: teamId,
          p_since: since,
          p_until: until,
        }),
        RPC_TIMEOUT_MS,
      );
      if (rpcErr) throw rpcErr;
      const rows = (data ?? []) as ChunkResult[];
      const filtered = await postFilterChunkRows(sb, rows, sc);
      const page = filtered.slice(offset, offset + matchCount);
      const hybridPage = page.map((r) => ({ ...r, source: "hybrid" as const }));
      const durationMs = Date.now() - t0;
      voidLogSearchToLink({
        userId,
        teamId,
        query,
        matchCount,
        resultCount: hybridPage.length,
        durationMs,
        offset,
        sourceTables,
        llmCalls,
        mode: "project_lookup",
        router,
        hybridChunkIds: filtered.map((r) => r.chunk_id),
        bestEntity: null,
        logTag: requestId,
      });
      return {
        mode: "project_lookup",
        query,
        router,
        router_error: routerError,
        resolved_entity: null,
        count: hybridPage.length,
        offset,
        results: hybridPage,
        llm_calls: llmCalls,
      };
    }

    // --- entity_lookup + confidence ---
    const useEntity = !req.skip_router &&
      router.intent === "entity_lookup" &&
      router.confidence >= ROUTER_CONF_THRESHOLD &&
      typeof router.primary_label === "string" &&
      router.primary_label.trim().length > 1 &&
      llmCalls < MAX_LLM_CALLS;

    if (useEntity) {
      const label = String(router.primary_label).trim();
      const typeFilter = (router.entity_types ?? []).filter((t) =>
        t === "contact" || t === "account" || t === "campaign"
      );
      const labelEmbedding = await embedWithRetry(embedFn, label);
      const [entRes, hybridResult] = await Promise.all([
        searchEntitiesResolve(sb, {
          name: label,
          nameEmbedding: labelEmbedding,
          limit: ENTITY_RESOLVE_LIMIT_EDGE,
          patOwnerUserId: null,
        }),
        rpcWithTimeout(
          sb.rpc("rag_hybrid_search_rrf", {
            query_text: qText,
            query_embedding: labelEmbedding,
            match_count: rpcMatchCount,
            p_source_tables: sourceTables,
            p_owner_user_id: userId,
            p_team_id: teamId,
            p_since: since,
            p_until: until,
          }),
          RPC_TIMEOUT_MS,
        ),
      ]);
      if (entRes.error) {
        console.error(`[${requestId}] search_entities_resolve`, entRes.error);
      }
      if (hybridResult.error) {
        throw hybridResult.error;
      }

      const erows = entRes.data as EntityRow[];
      const best = erows[0];
      let hybridRows = (hybridResult.data ?? []) as ChunkResult[];
      hybridRows = await postFilterChunkRows(sb, hybridRows, scope);

      if (best) {
        const okType = typeFilter.length === 0 || typeFilter.includes(best.entity_type);
        const isTextMatch = best.similarity >= 0.999;
        const okSim = isTextMatch || best.similarity >= 0.97;
        const labelWords = label.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const namePool = [best.canonical_name, ...(best.aliases ?? [])].map((s) => s.toLowerCase());
        const okName = labelWords.length === 0 || labelWords.every((w) => namePool.some((n) => n.includes(w)));
        if (okType && okSim && okName) {
          // Entity matched: use hybrid search results only (chunk→entity direct links removed).
          // Hybrid already contains semantic neighbours of the entity name.
          const merged = hybridRows.map((r) => ({
            chunk_id: r.chunk_id,
            confidence: r.rrf_score,
            source: "hybrid",
            content: r.content,
            metadata: r.metadata,
            source_updated_at: null as string | null,
          }));
          const paged = merged
            .slice(offset, offset + matchCount)
            .map(({ source_updated_at: _s, ...rest }) => rest);

          const durationMs = Date.now() - t0;
          const hybridOnlyIds = hybridRows.map((r) => r.chunk_id);
          voidLogSearchToLink({
            userId,
            teamId,
            query,
            matchCount,
            resultCount: paged.length,
            durationMs,
            offset,
            sourceTables,
            llmCalls,
            mode: "entity+hybrid",
            router,
            hybridChunkIds: hybridOnlyIds,
            bestEntity: best,
            logTag: requestId,
          });

          return {
            mode: "entity+hybrid",
            query,
            router,
            router_error: routerError,
            resolved_entity: {
              id: best.id,
              entity_type: best.entity_type,
              canonical_name: best.canonical_name,
              aliases: best.aliases,
              similarity: best.similarity,
            },
            count: paged.length,
            offset,
            results: paged,
            llm_calls: llmCalls,
          };
        }
      }

      // Fallthrough: hybrid with label embed
      const hybridPage = hybridRows
        .slice(offset, offset + matchCount)
        .map((r) => ({ ...r, source: "hybrid" as const }));
      const durationMs = Date.now() - t0;
      const hybridOnlyIds = hybridRows.map((r) => r.chunk_id);
      voidLogSearchToLink({
        userId,
        teamId,
        query,
        matchCount,
        resultCount: hybridPage.length,
        durationMs,
        offset,
        sourceTables,
        llmCalls,
        mode: "hybrid",
        router,
        hybridChunkIds: hybridOnlyIds,
        bestEntity: null,
        logTag: requestId,
      });
      return {
        mode: "hybrid",
        query,
        router,
        router_error: routerError,
        resolved_entity: null,
        count: hybridPage.length,
        offset,
        results: hybridPage,
        llm_calls: llmCalls,
      };
    }

    // --- pure hybrid ---
    const embedding = await hybridEmbedding(qText);
    const { data, error: rpcErr } = await rpcWithTimeout(
      sb.rpc("rag_hybrid_search_rrf", {
        query_text: qText,
        query_embedding: embedding,
        match_count: rpcMatchCount,
        p_source_tables: sourceTables,
        p_owner_user_id: userId,
        p_team_id: teamId,
        p_since: since,
        p_until: until,
      }),
      RPC_TIMEOUT_MS,
    );
    if (rpcErr) throw rpcErr;
    const allResults = (data ?? []) as ChunkResult[];
    const filtered = await postFilterChunkRows(sb, allResults, scope);
    const page = filtered.slice(offset, offset + matchCount).map((r) => ({ ...r, source: "hybrid" as const }));
    const durationMs = Date.now() - t0;
    const allChunkIds = filtered.map((r) => r.chunk_id);
    voidLogSearchToLink({
      userId,
      teamId,
      query,
      matchCount,
      resultCount: page.length,
      durationMs,
      offset,
      sourceTables,
      llmCalls,
      mode: "hybrid",
      router,
      hybridChunkIds: allChunkIds,
      bestEntity: null,
      logTag: requestId,
    });
    return {
      mode: "hybrid",
      query,
      router,
      router_error: routerError,
      resolved_entity: null,
      count: page.length,
      offset,
      results: page,
      llm_calls: llmCalls,
    };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(`[scopedSearch] runScopedSearch`, m);
    throw e;
  }
}

async function embedWithRetry(
  embedFn: (text: string) => Promise<number[]>,
  text: string,
  attempts = EMBED_RETRIES,
): Promise<number[]> {
  try {
    const vec = await embedFn(text);
    if (vec.length !== 384) throw new Error(`embed_dim_mismatch: got ${vec.length}`);
    return vec;
  } catch (err) {
    if (attempts > 0) return embedWithRetry(embedFn, text, attempts - 1);
    throw err;
  }
}
