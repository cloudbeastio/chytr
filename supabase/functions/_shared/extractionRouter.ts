/**
 * extractionRouter: threshold-gated auto-apply path (audit R3).
 */
import { tryExtractionDirectApply } from "./extractionDirectExecutor.ts";
import {
  buildExtractionApproval,
  extractionApprovalItemId,
  extractionItemKey,
  type ExtractionItem,
} from "./extractionPlan.ts";

type ExtractionDb = {
  from: (table: string) => any;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type RouterResult = {
  routed_direct: number;
  queued_approvals: number;
  errors: number;
};

type ThresholdRow = { action_type: string; threshold: number };

let _thresholdCache: Map<string, number> | null = null;
let _thresholdCachedAt = 0;
const THRESHOLD_TTL_MS = 5 * 60 * 1000;

async function loadThresholds(sb: ExtractionDb): Promise<Map<string, number>> {
  if (_thresholdCache && Date.now() - _thresholdCachedAt < THRESHOLD_TTL_MS) {
    return _thresholdCache;
  }
  const { data } = await sb.from("extraction_thresholds").select("action_type, threshold");
  const m = new Map<string, number>();
  for (const row of (data ?? []) as ThresholdRow[]) {
    m.set(row.action_type, row.threshold);
  }
  _thresholdCache = m;
  _thresholdCachedAt = Date.now();
  return m;
}

function getThreshold(cache: Map<string, number>, actionType: string): number {
  return cache.get(actionType) ?? cache.get("*") ?? 1.0;
}

export function clearExtractionThresholdCache(): void {
  _thresholdCache = null;
  _thresholdCachedAt = 0;
}

function extractionTitle(item: ExtractionItem): string {
  const p = item.payload ?? {};
  const name =
    (p.name as string | undefined) ??
    (p.entity_name as string | undefined) ??
    (p.description as string | undefined) ??
    (p.value as string | undefined) ??
    "";
  return `${item.action_type}${name ? `: ${String(name).slice(0, 80)}` : ""}`;
}

type SkillRec = { skill_slug: string; skill_id: string; priority: number };

async function fetchRecommendedSkills(
  sb: ExtractionDb,
  item: ExtractionItem,
): Promise<Record<string, number>> {
  try {
    const { data } = await sb.rpc("extraction_recommend_skills", {
      p_extraction: { action_type: item.action_type },
    });
    const rows = (data ?? []) as SkillRec[];
    if (!rows.length) {
      const { data: fallback } = await sb.rpc("extraction_recommend_skills", {
        p_extraction: { action_type: "fallback" },
      });
      const fb = (fallback ?? []) as SkillRec[];
      return Object.fromEntries(fb.map((r) => [r.skill_slug, r.priority]));
    }
    return Object.fromEntries(rows.map((r) => [r.skill_slug, r.priority]));
  } catch {
    return {};
  }
}

/**
 * Route extractions: auto-apply window (confidence >= threshold AND threshold < 1) or approval queue.
 */
export async function routeExtractions(
  sb: ExtractionDb,
  activityId: string,
  extractions: ExtractionItem[],
  ownerUserId: string,
  teamId: string | null,
): Promise<RouterResult> {
  const result: RouterResult = { routed_direct: 0, queued_approvals: 0, errors: 0 };
  if (!extractions.length) return result;

  let thresholds: Map<string, number>;
  try {
    thresholds = await loadThresholds(sb);
  } catch (e) {
    console.error(JSON.stringify({ evt: "extractionRouter_threshold_err", error: String(e) }));
    return result;
  }

  for (const item of extractions) {
    try {
      const threshold = getThreshold(thresholds, item.action_type);
      const passesGate = item.confidence >= threshold;

      if (passesGate && threshold < 1.0) {
        const direct = await tryExtractionDirectApply(sb, item, ownerUserId, teamId, activityId, threshold);
        if (direct === "applied") {
          result.routed_direct++;
          continue;
        }
        if (direct === "unhandled_type") {
          console.warn(JSON.stringify({
            evt: "extraction_router_direct_miss",
            activity_id: activityId,
            action_type: item.action_type,
            reason: direct,
          }));
        }
        /* fallthrough to approvals */
      }

      const skillVersions = await fetchRecommendedSkills(sb, item);
      const plan = buildExtractionApproval(activityId, item);
      const itemId = await extractionApprovalItemId(activityId, extractionItemKey(item));

      const { data: existing, error: existErr } = await sb
        .from("approvals")
        .select("id")
        .eq("activity_id", activityId)
        .eq("item_id", itemId)
        .eq("status", "pending")
        .limit(1);
      if (existErr) throw existErr;
      if (Array.isArray(existing) && existing.length > 0) {
        result.queued_approvals++;
        continue;
      }

      const { error } = await sb.from("approvals").insert({
        item_type: `extraction.${item.action_type}`,
        item_id: itemId,
        requested_by: "extraction-route",
        assigned_to: "human",
        title: extractionTitle(item),
        summary: typeof item.evidence_excerpt === "string"
          ? item.evidence_excerpt.slice(0, 500)
          : null,
        proposed_payload: { extraction: item, activity_id: activityId },
        on_approve: plan.on_approve,
        metadata: plan.metadata,
        status: "pending",
        activity_id: activityId,
        owner_user_id: ownerUserId,
        team_id: teamId,
        agent_skill_versions: Object.keys(skillVersions).length
          ? skillVersions
          : { "fallback-no-specific-rule": 1 },
      } as never);

      if (error) {
        const code = (error as { code?: string }).code;
        if (code === "23505") {
          result.queued_approvals++;
          continue;
        }
        console.error(JSON.stringify({
          evt: "extractionRouter_approval_insert_err",
          activity_id: activityId,
          action_type: item.action_type,
          error: error.message,
        }));
        result.errors++;
      } else {
        result.queued_approvals++;
      }
    } catch (e) {
      console.error(JSON.stringify({
        evt: "extractionRouter_item_err",
        activity_id: activityId,
        action_type: item.action_type,
        error: e instanceof Error ? e.message : String(e),
      }));
      result.errors++;
    }
  }

  return result;
}
