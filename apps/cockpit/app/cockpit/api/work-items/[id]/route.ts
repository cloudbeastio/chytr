import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  fetchChytrLogsByRuntimeRunId,
  fetchLocalChytrLogs,
} from "@/lib/chytrLogs";
import type { WorkItem } from "@/lib/workItems";

type LinkedEntity = {
  table: "accounts" | "contacts" | "deals" | "projects" | "campaigns";
  id: string;
  name: string | null;
};

type LinkedActivity = {
  id: string;
  type: string | null;
  source: string | null;
  source_id: string | null;
  occurred_at: string | null;
  summary: string | null;
  notion_page_id: string | null;
} | null;

/**
 * GET /cockpit/api/work-items/[id]
 *
 * Backing data for the work-item entity drawer. Returns the work item plus, when
 * the item points at an activity (source_kind='meeting_note' with a source_ref),
 * the activity's summary + every entity it links so the drawer can show clickable
 * chips (account / contact / deal / project / campaign) that hop into the same
 * drawer stack.
 *
 * When runtime_run_id is set, read redacted logs from the cb-main mirror
 * (chytr_agent_logs_list) first; fall back to live chytr_logs_list.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  try {
    const { data: rows, error } = await auth.sb.rpc("work_items_list", {
      p_limit: 1000,
      p_status: null,
    });
    if (error) throw new Error(error.message);
    const item = ((rows ?? []) as WorkItem[]).find((r) => r.id === id) ?? null;
    if (!item) return jsonErr("work item not found", 404);

    let activity: LinkedActivity = null;
    let entities: LinkedEntity[] = [];

    const sourceRef =
      item.source_kind === "meeting_note" ? item.source_ref : null;
    if (sourceRef) {
      const { data: act } = await auth.sb
        .from("activities")
        .select("id, type, source, source_id, occurred_at, summary, raw_payload, metadata")
        .eq("id", sourceRef)
        .maybeSingle<{
          id: string;
          type: string | null;
          source: string | null;
          source_id: string | null;
          occurred_at: string | null;
          summary: string | null;
          raw_payload: Record<string, unknown> | null;
          metadata: Record<string, unknown> | null;
        }>();

      if (act) {
        const notionId =
          (act.raw_payload && typeof act.raw_payload === "object"
            ? String((act.raw_payload as Record<string, unknown>).notion_page_id ?? "")
            : "") ||
          (act.metadata && typeof act.metadata === "object"
            ? String((act.metadata as Record<string, unknown>).notion_page_id ?? "")
            : "") ||
          null;
        activity = {
          id: act.id,
          type: act.type,
          source: act.source,
          source_id: act.source_id,
          occurred_at: act.occurred_at,
          summary: act.summary,
          notion_page_id: notionId && notionId !== "null" ? notionId : null,
        };

        const linkFetches = [
          {
            link: "activity_account_links",
            target: "accounts" as const,
            targetFk: "account_id",
            nameCol: "name",
          },
          {
            link: "activity_contact_links",
            target: "contacts" as const,
            targetFk: "contact_id",
            nameCol: "full_name",
          },
          {
            link: "activity_deal_links",
            target: "deals" as const,
            targetFk: "deal_id",
            nameCol: "name",
          },
          {
            link: "activity_project_links",
            target: "projects" as const,
            targetFk: "project_id",
            nameCol: "name",
          },
          {
            link: "activity_campaign_links",
            target: "campaigns" as const,
            targetFk: "campaign_id",
            nameCol: "name",
          },
        ];

        for (const spec of linkFetches) {
          const { data: linkRows } = await auth.sb
            .from(spec.link)
            .select(spec.targetFk)
            .eq("activity_id", act.id);
          const ids = Array.from(
            new Set(
              ((linkRows ?? []) as unknown as Array<Record<string, unknown>>)
                .map((r) => r[spec.targetFk])
                .filter((v): v is string => typeof v === "string" && v.length > 0),
            ),
          );
          if (ids.length === 0) continue;
          const { data: nameRows } = await auth.sb
            .from(spec.target)
            .select(`id, ${spec.nameCol}`)
            .in("id", ids);
          for (const row of (nameRows ?? []) as unknown as Array<Record<string, unknown>>) {
            entities.push({
              table: spec.target,
              id: String(row.id),
              name: (row[spec.nameCol] as string | null) ?? null,
            });
          }
        }
      }
    }

    const runtimeRunId =
      (typeof item.runtime_run_id === "string" && item.runtime_run_id.trim()) ||
      (typeof item.chyt_id === "string" && item.chyt_id.trim()) ||
      null;

    let execution: {
      runtime_run_id: string | null;
      logs: unknown[];
      error: string | null;
      skipped: string | null;
    } = {
      runtime_run_id: runtimeRunId,
      logs: [],
      error: null,
      skipped: runtimeRunId ? null : "no_runtime_run_id",
    };

    if (runtimeRunId) {
      const local = await fetchLocalChytrLogs(auth.sb, runtimeRunId, 100);
      if (local.ok && local.logs.length > 0) {
        execution = {
          runtime_run_id: runtimeRunId,
          logs: local.logs,
          error: null,
          skipped: null,
        };
      } else {
        const chytr = await fetchChytrLogsByRuntimeRunId(runtimeRunId, 100, auth.sb);
        execution = {
          runtime_run_id: runtimeRunId,
          logs: chytr.logs,
          error: chytr.error ?? local.error ?? null,
          skipped: chytr.skipped ?? null,
        };
      }
    }

    return jsonOk({ ok: true, item, activity, entities, execution });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
