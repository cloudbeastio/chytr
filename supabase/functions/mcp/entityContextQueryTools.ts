/**
 * entity_context_query (T#######, 2026-09-22).
 *
 * resolve -> hybrid entity pack: given a question + an entity (by id or, when
 * unique, by name), returns a structured entity card, hybrid-RAG-ranked chunks
 * SCOPED to that entity's own activities/notes (never a global RAG dump), and
 * that entity's open/recent tasks (via task_links).
 *
 * Wired into TOOLS via spread in index.ts, same pattern as TASK_COMMENT_TOOLS /
 * AGENT_BUS_TOOLS — keep this file as the SoT for this tool.
 *
 * Design notes ((internal design doc) context: CB Cockpit T#######):
 *  - entity_id is a search_entities.id (same identity model as entity_get /
 *    entity_match_search) — NOT the CRM table's own PK. record_table/record_id
 *    (resolved from search_entities) is the CRM row.
 *  - Card assembly reuses entity_get_full for contact/account/deal (deal via
 *    the same enrichDealEntityGet-style post-fetch index.ts already added for
 *    entity_get, T#######) — this file adds the equivalent for project/campaign
 *    rather than duplicating the contact/account canonical-rollup logic.
 *  - RAG scoping calls entity_context_scope_ids(record_table, record_id) (new
 *    migration 20260922124300) to get the entity's own (source_table,
 *    source_id) rows, then rag_hybrid_search_rrf's new p_source_ids filter
 *    (same migration) to scope the hybrid search — never a raw rag_search.
 *  - Tasks: task_links has no CHECK on link_type; 'account'/'contact'/
 *    'campaign' are in live use (20260921154129_wiki_task_proposed_links_
 *    account_contact.sql), 'deal'/'project' are not written by anything yet.
 *    Reading a scope with no producer just returns an empty tasks[] — "join
 *    path OK for v1" per the task's own success criteria.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { toNumberVector384 } from "../_shared/embeddingVec.ts";
import { enrichDealEntityGet } from "../_shared/dealCardEnrich.ts";

export type EntityContextQueryToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type EntityContextQueryToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: EntityContextQueryToolCtx) => Promise<unknown>;
};

const ENTITY_TYPE_TO_RECORD_TABLE: Record<string, string> = {
  contact: "contacts",
  account: "accounts",
  deal: "deals",
  project: "projects",
  campaign: "campaigns",
};

const NOTE_ELIGIBLE_TABLES = new Set(["contacts", "accounts", "deals", "projects"]);

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

async function embedQuestion(question: string): Promise<number[]> {
  const m = new Supabase.ai.Session("gte-small");
  const vec = await m.run(question, { mean_pool: true, normalize: true });
  return toNumberVector384(vec, 384);
}

/**
 * Small, curated card fetch for record tables entity_get_full does not cover
 * (contacts/accounts/deals go through entity_get_full directly in run() —
 * this is only ever called for project/campaign).
 */
async function fetchCardForRecordTable(
  serviceSb: SupabaseClient,
  recordTable: string,
  recordId: string,
  _ownerUserId: string,
): Promise<Record<string, unknown>> {
  if (recordTable === "projects") {
    const { data: project, error } = await serviceSb
      .from("projects")
      .select("*")
      .eq("id", recordId)
      .maybeSingle();
    if (error) return { card_error: errMsg(error) };
    return { project: project ?? null };
  }

  if (recordTable === "campaigns") {
    const { data: campaign, error } = await serviceSb
      .from("campaigns")
      .select("*")
      .eq("id", recordId)
      .maybeSingle();
    if (error) return { card_error: errMsg(error) };
    return { campaign: campaign ?? null };
  }

  return {};
}

/** Last-10 activities + last-10 notes for a project/campaign, mirroring entity_get_full's shape. */
async function fetchActivitiesAndNotes(
  serviceSb: SupabaseClient,
  recordTable: string,
  recordId: string,
  ownerUserId: string,
  activityIds: string[],
): Promise<{ activities: unknown[]; recent_notes: unknown[] }> {
  let activities: unknown[] = [];
  if (activityIds.length) {
    const { data, error } = await serviceSb
      .from("activities")
      .select("id, type, source, occurred_at, summary")
      .in("id", activityIds)
      .order("occurred_at", { ascending: false, nullsFirst: false })
      .limit(10);
    if (!error) activities = data ?? [];
  }

  let recent_notes: unknown[] = [];
  if (NOTE_ELIGIBLE_TABLES.has(recordTable)) {
    const { data, error } = await serviceSb
      .from("entity_notes")
      .select("id, author, body, source_activity_id, metadata, occurred_at")
      .eq("entity_table", recordTable)
      .eq("entity_id", recordId)
      .eq("owner_user_id", ownerUserId)
      .order("occurred_at", { ascending: false })
      .limit(10);
    if (!error) recent_notes = data ?? [];
  }

  return { activities, recent_notes };
}

async function fetchOpenTasksForEntity(
  serviceSb: SupabaseClient,
  entityType: string,
  recordId: string,
  limit: number,
): Promise<unknown[]> {
  const { data: links, error: linkErr } = await serviceSb
    .from("task_links")
    .select("task_id")
    .eq("link_type", entityType)
    .eq("link_id", recordId);
  if (linkErr || !links?.length) return [];

  const taskIds = [...new Set(links.map((l: { task_id: string }) => l.task_id).filter(Boolean))];
  if (!taskIds.length) return [];

  const { data: tasks, error: taskErr } = await serviceSb
    .from("tasks")
    .select("id, short_id, title, status, priority, due_date, domain, updated_at")
    .in("id", taskIds)
    .in("status", ["backlog", "todo", "doing", "stuck"])
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (taskErr) return [];
  return tasks ?? [];
}

export const ENTITY_CONTEXT_QUERY_TOOLS: Record<string, EntityContextQueryToolDef> = {
  entity_context_query: {
    scopes: ["rag:read"],
    description:
      "resolve -> hybrid entity pack: given a question + an entity (entity_id from entity_match_search, or entity_name to resolve first when unique), returns the entity's card (contact/account/deal/project/campaign), hybrid-RAG-ranked chunks scoped to that entity's own activities/notes (never a global RAG dump), and its open/recent tasks (task_links join, best-effort — deal/project link_type has no producer yet). Prefer this over raw rag_search for any entity-scoped question.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Natural-language question to answer about this entity" },
        entity_type: {
          type: "string",
          enum: ["contact", "account", "campaign", "deal", "project"],
          description: "Which CRM entity type entity_id/entity_name refers to",
        },
        entity_id: {
          type: "string",
          description: "UUID from search_entities (returned by entity_match_search / entity_get). Preferred over entity_name.",
        },
        entity_name: {
          type: "string",
          description: "Resolve-first: only used when entity_id is omitted. Errors with candidates if the name is ambiguous or unresolved — never guesses.",
        },
        since: { type: "string", description: "ISO8601 — only chunks updated on/after this" },
        until: { type: "string", description: "ISO8601 — only chunks updated before this" },
        source_tables: {
          type: "array",
          items: { type: "string" },
          description: "Optional: further restrict the RAG source tables (default: whatever entity_context_scope_ids resolves for this entity)",
        },
        include_tasks: { type: "boolean", default: true },
        include_activities: { type: "boolean", default: true },
        include_notes: { type: "boolean", default: true },
        match_count: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        team_id: { type: "string" },
      },
      required: ["question", "entity_type"],
    },
    async run({ sb, serviceSb, args, patOwnerUserId, authUserId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) {
        return { resolved: false, error: "auth", message: "Could not resolve account owner for this token." };
      }

      const question = str(args.question);
      if (!question) {
        return { resolved: false, error: "invalid_arguments", message: "question is required." };
      }
      const entityType = str(args.entity_type).toLowerCase();
      const recordTable = ENTITY_TYPE_TO_RECORD_TABLE[entityType];
      if (!recordTable) {
        return {
          resolved: false,
          error: "invalid_arguments",
          message: `entity_type must be one of ${Object.keys(ENTITY_TYPE_TO_RECORD_TABLE).join(", ")}.`,
        };
      }

      let entityId = str(args.entity_id);
      let recordId = "";
      let canonicalName: string | null = null;

      if (entityId) {
        const { data: se, error: seErr } = await serviceSb
          .from("search_entities")
          .select("id, entity_type, record_table, record_id, canonical_name")
          .eq("id", entityId)
          .eq("owner_user_id", ownerUserId)
          .maybeSingle();
        if (seErr) {
          return { resolved: false, error: "rpc_failed", message: errMsg(seErr) };
        }
        if (!se) {
          return { resolved: false, error: "not_found", message: "No entity with this id for your account." };
        }
        if (String(se.record_table ?? "") !== recordTable) {
          return {
            resolved: false,
            error: "type_mismatch",
            message: `entity_id resolves to record_table=${se.record_table}, not ${recordTable} (entity_type=${entityType}).`,
          };
        }
        recordId = String(se.record_id ?? "");
        canonicalName = (se.canonical_name as string | null) ?? null;
      } else {
        const entityName = str(args.entity_name);
        if (!entityName) {
          return {
            resolved: false,
            error: "invalid_arguments",
            message: "One of entity_id or entity_name is required.",
          };
        }
        const nameVec = await embedQuestion(entityName);
        const rpcArgs: Record<string, unknown> = {
          p_name: entityName,
          p_name_embedding: nameVec,
          p_limit: 10,
        };
        if (ownerUserId) rpcArgs.p_owner_user_id = ownerUserId;
        const { data: rows, error: resolveErr } = await sb.rpc("search_entities_resolve", rpcArgs);
        if (resolveErr) {
          return { resolved: false, error: "rpc_failed", message: errMsg(resolveErr) };
        }
        const candidates = ((rows ?? []) as Array<Record<string, unknown>>).filter(
          (r) => String(r.entity_type ?? "").toLowerCase() === entityType,
        );
        if (candidates.length === 0) {
          return { resolved: false, error: "no_match", message: `No ${entityType} matched "${entityName}".`, candidates: [] };
        }
        if (candidates.length > 1) {
          // Never guess (repo doctrine: fuzzy match never auto-merges) — hand
          // the ranked candidates back for the caller/human to disambiguate.
          return {
            resolved: false,
            error: "ambiguous",
            message: `${candidates.length} ${entityType} candidates matched "${entityName}" — pass entity_id to disambiguate.`,
            candidates: candidates.map((c) => ({
              entity_id: c.id,
              canonical_name: c.canonical_name,
              similarity: c.similarity,
              record_id: c.record_id ?? null,
            })),
          };
        }
        const only = candidates[0];
        entityId = String(only.id ?? "");
        recordId = String(only.record_id ?? "");
        canonicalName = (only.canonical_name as string | null) ?? null;
        if (!recordId) {
          return {
            resolved: false,
            error: "unresolvable_record",
            message: `Matched "${entityName}" in the entity index but it has no linked ${recordTable} row.`,
          };
        }
      }

      // ---- card ----
      let card: Record<string, unknown> = {};
      if (recordTable === "contacts" || recordTable === "accounts" || recordTable === "deals") {
        const { data: full, error: fullErr } = await serviceSb.rpc("entity_get_full", {
          p_entity_id: entityId,
          p_owner_user_id: ownerUserId,
        });
        if (fullErr) {
          card = { card_error: errMsg(fullErr) };
        } else if (full && typeof full === "object") {
          card = full as Record<string, unknown>;
          if (recordTable === "deals") {
            // Reuse entity_get's own post-fetch enrichment (fills card.deal,
            // card.account, card.deal_contacts) instead of a partial re-fetch that
            // only ever populated card.deal — see that function's docstring for
            // why entity_get_full alone can't answer this for deals.
            await enrichDealEntityGet(serviceSb, card);
          }
        }
      } else {
        const staticCard = await fetchCardForRecordTable(serviceSb, recordTable, recordId, ownerUserId);
        card = { entity: { record_table: recordTable, record_id: recordId }, ...staticCard };
      }

      // ---- entity-scoped RAG source ids ----
      const { data: scopeRows, error: scopeErr } = await serviceSb.rpc("entity_context_scope_ids", {
        p_record_table: recordTable,
        p_record_id: recordId,
      });
      if (scopeErr) {
        console.error("[mcp] entity_context_query scope_ids", errMsg(scopeErr));
      }
      const scoped = (scopeRows ?? []) as Array<{ source_table: string; source_id: string }>;
      const sourceIds = [...new Set(scoped.map((r) => r.source_id).filter(Boolean))];
      let derivedSourceTables = [...new Set(scoped.map((r) => r.source_table).filter(Boolean))];
      if (Array.isArray(args.source_tables) && (args.source_tables as unknown[]).length) {
        const requested = new Set((args.source_tables as string[]).map((t) => String(t)));
        derivedSourceTables = derivedSourceTables.filter((t) => requested.has(t));
      }

      // Fill in activities/notes for the non-entity_get_full branches now that
      // we have this entity's own activity ids.
      const includeActivities = args.include_activities !== false;
      const includeNotes = args.include_notes !== false;
      if (recordTable === "projects" || recordTable === "campaigns") {
        const activityIds = scoped.filter((r) => r.source_table === "activities").map((r) => r.source_id);
        const { activities, recent_notes } = await fetchActivitiesAndNotes(
          serviceSb,
          recordTable,
          recordId,
          ownerUserId,
          activityIds,
        );
        if (includeActivities) card.activities = activities;
        if (includeNotes) card.recent_notes = recent_notes;
      }

      // ---- hybrid RAG, scoped ----
      let chunks: unknown[] = [];
      if (sourceIds.length && derivedSourceTables.length) {
        const qvec = await embedQuestion(question);
        const matchCount = Math.min(50, Math.max(1, Number(args.match_count ?? 20)));
        const rpc: Record<string, unknown> = {
          query_text: question,
          query_embedding: qvec,
          match_count: matchCount,
          p_owner_user_id: ownerUserId,
          p_source_tables: derivedSourceTables,
          p_source_ids: sourceIds,
        };
        if (typeof args.team_id === "string" && args.team_id.length) rpc.p_team_id = args.team_id;
        if (typeof args.since === "string" && args.since.length) rpc.p_since = args.since;
        if (typeof args.until === "string" && args.until.length) rpc.p_until = args.until;
        const { data: ragRows, error: ragErr } = await sb.rpc("rag_hybrid_search_rrf", rpc);
        if (!ragErr) chunks = ragRows ?? [];
      }

      // ---- open/recent tasks ----
      let tasks: unknown[] = [];
      if (args.include_tasks !== false && recordId) {
        tasks = await fetchOpenTasksForEntity(serviceSb, entityType, recordId, 20);
      }

      return {
        resolved: true,
        entity: {
          entity_id: entityId,
          entity_type: entityType,
          record_table: recordTable,
          record_id: recordId,
          canonical_name: canonicalName,
          card,
        },
        chunks,
        tasks,
        scope: { source_tables: derivedSourceTables, source_id_count: sourceIds.length },
        fetched_at: new Date().toISOString(),
      };
    },
  },
};
