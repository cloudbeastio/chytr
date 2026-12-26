import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { toNumberVector384 } from "../_shared/embeddingVec.ts";
import {
  buildEntityMatchResults,
  type MatchedEntity,
  searchEntitiesResolve,
} from "../_shared/entityMatchSearch.ts";
import {
  findLikelyDuplicateTasks,
  type TaskDuplicateHit,
} from "../_shared/taskDedupeGuard.ts";

const EMBED_MODEL = "gte-small";
const EMBED_DIM = 384;
const MAX_LIMIT = 25;
const DEFAULT_LIMIT = 8;
const INDEX_TYPES = new Set(["contact", "account", "campaign"]);

function taskHitToEntity(hit: TaskDuplicateHit): MatchedEntity {
  const bits = [hit.short_id, hit.status, hit.description_excerpt].filter(
    (part): part is string => !!part,
  );
  const summary = bits.length ? bits.join(" — ") : null;
  return {
    entity_id: hit.task_id,
    entity_type: "task",
    canonical_name: hit.title,
    similarity: hit.similarity,
    record_table: "tasks",
    record_id: hit.task_id,
    summary: summary && summary.length > 280 ? `${summary.slice(0, 280)}…` : summary,
    lane: "trgm",
    task_short_id: hit.short_id,
    task_status: hit.status,
    project_id: hit.project_id,
    matched_on: hit.matched_on,
  };
}

function stringList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.map((x) => String(x).trim()).filter(Boolean);
  return out.length ? out : null;
}

function optionalNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function runEntitySearch(
  sb: SupabaseClient,
  args: Record<string, unknown>,
  opts: {
    patOwnerUserId: string | null;
    authUserId: string | null;
    requestStartedMs: number;
    serviceSb: SupabaseClient;
  },
  // Phase 3 (contact canonical rollup §4.5): results are collapsed to one row
  // per PERSON. `record_id` is the MASTER, and `matched_via` names the sub
  // address that routed us there when a sub is what matched. A caller may link
  // to `record_id` OR to `matched_via.identity_id` — both are correct, and the
  // response makes the choice explicit rather than re-fragmenting the person.
): Promise<{ entities: MatchedEntity[] }> {
  const q = String(args.query ?? "").trim();
  if (!q) throw new Error("query required");

  const limit = Math.min(
    Math.max(Number(args.limit ?? DEFAULT_LIMIT), 1),
    MAX_LIMIT,
  );

  const rawTypes = Array.isArray(args.entity_types) ? args.entity_types as unknown[] : [];
  const typeFilter = rawTypes
    .map((x) => String(x).toLowerCase())
    .filter((t) => INDEX_TYPES.has(t) || t === "task");
  const wantsTask = typeFilter.includes("task");
  const indexTypes = typeFilter.filter((t) => t !== "task");
  // Tasks are opt-in. An unfiltered name search stays on the entity index.
  const wantsIndex = !wantsTask || indexTypes.length > 0;

  let entities: MatchedEntity[] = [];
  if (wantsIndex) {
    const session = new Supabase.ai.Session(EMBED_MODEL);
    const vecRaw = await session.run(q, { mean_pool: true, normalize: true });
    const qvec = toNumberVector384(vecRaw, EMBED_DIM);

    const { data: rawRows, error: rpcErr } = await searchEntitiesResolve(sb, {
      name: q,
      nameEmbedding: qvec,
      limit,
      patOwnerUserId: opts.patOwnerUserId,
    });
    if (rpcErr) throw rpcErr;

    const built = await buildEntityMatchResults(
      sb,
      rawRows,
      {
        query: q,
        typeFilter: indexTypes,
        matchCount: limit,
        requestStartedMs: opts.requestStartedMs,
        serviceSb: opts.serviceSb,
        patOwnerUserId: opts.patOwnerUserId,
        authUserId: opts.authUserId,
      },
    );
    entities = built.entities;
  }

  if (wantsTask) {
    const owner = opts.patOwnerUserId ?? opts.authUserId;
    if (!owner) throw new Error("task match requires an authenticated owner");
    const hits = await findLikelyDuplicateTasks(sb, {
      query: q,
      projectId: typeof args.project_id === "string" ? args.project_id : null,
      ownerUserId: owner,
      statuses: stringList(args.status),
      recencyDays: optionalNumber(args.recency_days),
      doneWindowDays: optionalNumber(args.done_window_days),
      limit,
    });
    entities = [...entities, ...hits.map(taskHitToEntity)]
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  return { entities };
}
