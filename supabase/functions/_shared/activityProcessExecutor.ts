/**
 * Stage 2 (cb-activity-process): persist Claude JSON actions into CRM tables + audit row.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { sha256Hex } from "./hash.ts";

const ALLOWED_ENTITY_TYPES = new Set(["contact", "account", "deal", "project"]);

export type Stage2ActivityContext = {
  activityId: string;
  ownerUserId: string;
  teamId: string | null;
};

export type Stage2EffectsResult = {
  mentions_attempted: number;
  mentions_written: number;
  merge_proposals_attempted: number;
  merge_proposals_written: number;
  scorecard_actions_attempted: number;
  scorecard_actions_written: number;
  /** Non-empty Claude metadata_patch blob (caller applies shallow merge on activities row). */
  metadata_patch_requested: boolean;
  skipped_entries: Record<string, unknown>[];
};

function warnSkip(evt: string, detail: Record<string, unknown>): void {
  console.warn(JSON.stringify({ evt: `stage2_skip_${evt}`, ...detail }));
}

function asObjectArray(raw: unknown, field: string): Record<string, unknown>[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warnSkip("bad_shape", { field, got: typeof raw });
    return [];
  }
  return raw.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x));
}

function clamp01(n: unknown): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function uuidLooksValid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
}

async function searchEntityExists(sb: SupabaseClient, entityId: string): Promise<boolean> {
  const { data, error } = await sb.from("search_entities").select("id").eq("id", entityId).limit(1).maybeSingle();
  if (error) {
    warnSkip("search_entity_lookup_err", { entity_id: entityId, message: error.message });
    return false;
  }
  return Boolean(data);
}

async function mentionAlreadyExists(
  sb: SupabaseClient,
  activityId: string,
  entityId: string,
  entityType: string,
): Promise<boolean> {
  const { data, error } = await sb.from("mentions").select("id").eq("activity_id", activityId).eq("entity_id", entityId).eq(
    "entity_type",
    entityType,
  ).limit(1).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function scorecardItemId(sb: SupabaseClient, recordTable: string, recordId: string): Promise<string> {
  const { data, error } = await sb.from("entity_scorecards").select("id").eq("record_table", recordTable).eq(
    "record_id",
    recordId,
  ).order("computed_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (data?.id) return String(data.id);
  return crypto.randomUUID();
}

/** Hash one scorecard_action for idempotency (stable stringify). */
export async function stableScorecardActionHash(action: Record<string, unknown>): Promise<string> {
  const keys = [...Object.keys(action)].sort();
  const norm: Record<string, unknown> = {};
  for (const k of keys) norm[k] = action[k];
  return await sha256Hex(JSON.stringify(norm));
}

/**
 * Persist Stage 2 side effects; caller updates activities.metadata + inserts stage2_execution_audit.
 */
export async function executeStage2Actions(
  sb: SupabaseClient,
  parsed: Record<string, unknown>,
  ctx: Stage2ActivityContext,
): Promise<Stage2EffectsResult> {
  const skipped: Record<string, unknown>[] = [];

  let mentions_attempted = 0;
  let mentions_written = 0;
  let merge_proposals_attempted = 0;
  let merge_proposals_written = 0;
  let scorecard_actions_attempted = 0;
  let scorecard_actions_written = 0;
  const mentionAdds = asObjectArray(parsed["mention_adds_allowed"], "mention_adds_allowed");
  const merges = asObjectArray(parsed["merge_proposals"], "merge_proposals");
  const scoreActs = asObjectArray(parsed["scorecard_actions"], "scorecard_actions");
  const metadataPatchRaw = parsed["metadata_patch"];

  mentions_attempted = mentionAdds.length;
  merge_proposals_attempted = merges.length;
  scorecard_actions_attempted = scoreActs.length;

  for (const m of mentionAdds) {
    try {
      const entityId = String(m["entity_id"] ?? "").trim();
      const entityType = String(m["entity_type"] ?? "").trim().toLowerCase();
      const evidence = String(m["evidence"] ?? m["evidence_excerpt"] ?? "").slice(0, 8000);

      if (!uuidLooksValid(entityId)) {
        skipped.push({ kind: "mention", reason: "invalid_entity_id", entry: m });
        warnSkip("mention_bad_id", { activity_id: ctx.activityId, entity_id: entityId });
        continue;
      }
      if (!ALLOWED_ENTITY_TYPES.has(entityType)) {
        skipped.push({ kind: "mention", reason: "bad_entity_type", entry: m });
        warnSkip("mention_bad_type", { activity_id: ctx.activityId, entityType });
        continue;
      }

      const ok = await searchEntityExists(sb, entityId);
      if (!ok) {
        skipped.push({ kind: "mention", reason: "search_entity_missing", entity_id: entityId, entry: m });
        warnSkip("mention_entity_missing", { activity_id: ctx.activityId, entity_id: entityId });
        continue;
      }

      if (await mentionAlreadyExists(sb, ctx.activityId, entityId, entityType)) {
        warnSkip("mention_idempotent_hit", { activity_id: ctx.activityId, entity_id: entityId, entity_type: entityType });
        continue;
      }

      const conf = clamp01(m["confidence"]);
      const row = {
        activity_id: ctx.activityId,
        entity_id: entityId,
        entity_type: entityType,
        confidence: conf,
        evidence_excerpt: evidence || null,
        owner_user_id: ctx.ownerUserId,
        team_id: ctx.teamId,
      };

      const { error: ie } = await sb.from("mentions").insert(row as never);
      if (ie) {
        skipped.push({ kind: "mention", reason: ie.message, entry: m });
        warnSkip("mention_insert_err", { activity_id: ctx.activityId, message: ie.message });
        continue;
      }
      mentions_written++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      skipped.push({ kind: "mention", reason: msg, entry: m });
      warnSkip("mention_ex", { activity_id: ctx.activityId, message: msg });
    }
  }

  for (const mp of merges) {
    try {
      const canonical = String(mp["proposed_canonical"] ?? "").trim().slice(0, 2048);
      const reasoning = String(mp["reasoning"] ?? "").trim().slice(0, 8000) ||
        canonical ||
        "stage2_merge_proposal";
      const idsRaw = mp["source_entity_ids"];
      if (!Array.isArray(idsRaw) || idsRaw.length < 2) {
        skipped.push({ kind: "merge_proposal", reason: "need_two_entity_ids", entry: mp });
        warnSkip("merge_short_ids", { activity_id: ctx.activityId });
        continue;
      }
      const uuids = idsRaw.map((x) => String(x).trim()).filter(uuidLooksValid);
      const uniq: string[] = [];
      const seen = new Set<string>();
      for (const u of uuids) {
        if (seen.has(u)) continue;
        seen.add(u);
        uniq.push(u);
      }

      let allExist = true;
      for (const id of uniq) {
        const ex = await searchEntityExists(sb, id);
        if (!ex) {
          allExist = false;
          skipped.push({ kind: "merge_proposal", reason: "missing_search_entity", entity_id: id, entry: mp });
          warnSkip("merge_entity_missing", { activity_id: ctx.activityId, entity_id: id });
        }
      }
      if (!allExist) continue;

      if (uniq.length < 2) {
        skipped.push({ kind: "merge_proposal", reason: "less_than_two_valid_ids", entry: mp });
        continue;
      }

      const aId = uniq[0]!;
      const bId = uniq[1]!;

      const { data: entA } = await sb.from("search_entities").select("entity_type, owner_user_id, team_id").eq("id", aId)
        .limit(1).maybeSingle();
      if (!entA) continue;
      const et = String((entA as Record<string, unknown>)["entity_type"] ?? "");

      const fpSeed = canonical + "::" + [...uniq].sort().join("|");
      const proposal_fingerprint = await sha256Hex(fpSeed);

      const { data: dup } = await sb.from("search_entity_merge_candidates").select("id").eq(
        "source_activity_id",
        ctx.activityId,
      ).eq("proposal_fingerprint", proposal_fingerprint).limit(1).maybeSingle();
      if (dup) {
        warnSkip("merge_idempotent_hit", { activity_id: ctx.activityId, proposal_fingerprint });
        continue;
      }

      const propConfRaw = mp["confidence_score"] ?? mp["confidence"];
      const ins = {
        owner_user_id: ctx.ownerUserId,
        team_id: ctx.teamId,
        entity_a_id: aId,
        entity_b_id: bId,
        entity_type: et,
        vector_sim: null,
        trgm_sim: null,
        reason: reasoning,
        status: "pending",
        proposed_canonical_name: canonical || null,
        source_entity_ids: uniq,
        proposal_confidence: clamp01(propConfRaw),
        source_activity_id: ctx.activityId,
        proposal_fingerprint,
      };

      const { error: me } = await sb.from("search_entity_merge_candidates").insert(ins as never);
      if (me) {
        if (me.code === "23505") {
          warnSkip("merge_unique_conflict_skip", { activity_id: ctx.activityId });
          continue;
        }
        skipped.push({ kind: "merge_proposal", reason: me.message, entry: mp });
        warnSkip("merge_insert_err", { activity_id: ctx.activityId, message: me.message });
        continue;
      }
      merge_proposals_written++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      skipped.push({ kind: "merge_proposal", reason: msg, entry: mp });
      warnSkip("merge_ex", { activity_id: ctx.activityId, message: msg });
    }
  }

  for (const sc of scoreActs) {
    try {
      const recordTable = String(sc["record_table"] ?? "").trim().toLowerCase();
      const recordId = String(sc["record_id"] ?? "").trim();
      const actionSnapshot = JSON.parse(JSON.stringify(sc)) as Record<string, unknown>;

      if (recordTable !== "contacts" && recordTable !== "accounts") {
        skipped.push({ kind: "scorecard_action", reason: "bad_record_table", entry: sc });
        continue;
      }
      if (!uuidLooksValid(recordId)) {
        skipped.push({ kind: "scorecard_action", reason: "invalid_record_id", entry: sc });
        continue;
      }

      const actionHash = await stableScorecardActionHash(actionSnapshot);

      const { data: dupA } = await sb.from("approvals").select("id").eq("source_activity_id", ctx.activityId).eq(
        "stage2_action_hash",
        actionHash,
      ).eq("item_type", "scorecard_action").limit(1).maybeSingle();

      if (dupA) {
        warnSkip("scorecard_idempotent_hit", { activity_id: ctx.activityId });
        continue;
      }

      const item_id = await scorecardItemId(sb, recordTable, recordId);
      const { error: se } = await sb.from("approvals").insert({
        item_type: "scorecard_action",
        item_id,
        item_snapshot: actionSnapshot,
        requested_by: "cb-activity-process",
        assigned_to: ctx.ownerUserId,
        status: "pending",
        owner_user_id: ctx.ownerUserId,
        team_id: ctx.teamId,
        activity_id: ctx.activityId,
        source_activity_id: ctx.activityId,
        stage2_action_hash: actionHash,
        proposed_payload: {},
        title:
          `${String(sc["action"] ?? "scorecard")}: ${String(sc["field"] ?? "")}`.slice(0, 500),
      } as never);

      if (se) {
        if (se.code === "23505") {
          warnSkip("scorecard_unique_conflict_skip", {});
          continue;
        }
        skipped.push({ kind: "scorecard_action", reason: se.message, entry: sc });
        warnSkip("scorecard_insert_err", { message: se.message });
        continue;
      }
      scorecard_actions_written++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      skipped.push({ kind: "scorecard_action", reason: msg, entry: sc });
      warnSkip("scorecard_ex", { message: msg });
    }
  }

  const metadata_patch_requested = Boolean(
    typeof metadataPatchRaw === "object" && metadataPatchRaw !== null && !Array.isArray(metadataPatchRaw) &&
      Object.keys(metadataPatchRaw as object).length > 0,
  );

  return {
    mentions_attempted,
    mentions_written,
    merge_proposals_attempted,
    merge_proposals_written,
    scorecard_actions_attempted,
    scorecard_actions_written,
    metadata_patch_requested,
    skipped_entries: skipped,
  };
}

export type Stage2AuditInsert = {
  activity_id: string;
  mentions_attempted: number;
  mentions_written: number;
  merge_proposals_attempted: number;
  merge_proposals_written: number;
  scorecard_actions_attempted: number;
  scorecard_actions_written: number;
  metadata_patch_applied: boolean;
  skipped_entries: Record<string, unknown>[];
  error: string | null;
};

export async function insertStage2AuditRow(sb: SupabaseClient, audit: Stage2AuditInsert): Promise<void> {
  const { error } = await sb.from("stage2_execution_audit").insert(audit as never);
  if (error) throw error;
}
