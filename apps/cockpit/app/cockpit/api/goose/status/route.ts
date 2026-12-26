// GET /cockpit/api/goose/status (T#######, design §5.3)
import { jsonOk, requireUser } from "@/lib/api/http";
import { gooseRpcError, linkTable, parseContextParam } from "@/lib/goose/server";
import type { GooseRecordFlag, GooseStatusSummary } from "@/lib/goose/contracts";

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { data: summaryData, error: summaryError } = await auth.sb.rpc("goose_status_summary", {});
  if (summaryError) return gooseRpcError(summaryError, "goose_status_summary failed");
  const summary = summaryData as GooseStatusSummary;

  const url = new URL(request.url);
  const recordsRaw = url.searchParams.get("records");
  const refs: { table: string; id: string }[] = recordsRaw
    ? recordsRaw
        .split(",")
        .map((s) => s.trim())
        .slice(0, 200)
        .map((s) => parseContextParam(s))
        .filter((r): r is { table: string; id: string } => r !== null)
    : [];

  if (refs.length === 0) {
    return jsonOk({ ok: true, summary });
  }

  const { data: flagsData, error: flagsError } = await auth.sb.rpc("goose_record_flags", { p_refs: refs });
  if (flagsError) return gooseRpcError(flagsError, "goose_record_flags failed");

  const rows = flagsData as unknown[];
  const flags: GooseRecordFlag[] = [];
  for (const raw of rows) {
    const row = raw as Record<string, unknown>;
    const table = linkTable(String(row.link_type ?? ""));
    if (table === null) continue;
    const link_id = row.link_id;
    if (typeof link_id !== "string") continue;
    flags.push({
      table,
      id: link_id,
      needs_input: Number(row.needs_input ?? 0),
      failed: Number(row.failed ?? 0),
      stalled: Number(row.stalled ?? 0),
      proposals_open: Number(row.proposals_open ?? 0),
    });
  }

  return jsonOk({ ok: true, summary, flags });
}
