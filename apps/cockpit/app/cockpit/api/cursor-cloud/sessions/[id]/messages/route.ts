import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  basicAuthFromApiKey,
  CURSOR_CLOUD_API_BASE,
  isBusyRunStatus,
  isBusySessionState,
  type CursorCloudSessionRow,
} from "@/lib/cursorCloudApi";

/**
 * POST /cockpit/api/cursor-cloud/sessions/[id]/messages
 * Follow-up: POST /v1/agents/{bc_id}/runs — 409 agent_busy → UI keeps composer disabled.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  const body = await readJson<{ text?: string }>(request);
  const text = body?.text?.trim() ?? "";
  if (!text) return jsonErr("text required", 400);

  try {
    const { data: sessRaw, error: sessErr } = await auth.sb.rpc(
      "cursor_cloud_session_get",
      { p_id: id },
    );
    if (sessErr) {
      if (/forbidden/i.test(sessErr.message)) return jsonErr("forbidden", 403);
      throw new Error(sessErr.message);
    }
    if (!sessRaw) return jsonErr("not found", 404);
    const session = sessRaw as CursorCloudSessionRow;

    if (isBusySessionState(session.state) || isBusyRunStatus(session.run_status)) {
      return jsonErr("agent_busy", 409);
    }

    const { data: secrets, error: secErr } = await auth.sb.rpc(
      "cursor_integration_get_secrets",
    );
    if (secErr) throw new Error(secErr.message);
    const apiKey =
      secrets && typeof secrets === "object" &&
        typeof (secrets as { api_key?: unknown }).api_key === "string"
        ? String((secrets as { api_key: string }).api_key).trim()
        : "";
    if (!apiKey) return jsonErr("cursor_api_key_missing", 400);

    const resp = await fetch(
      `${CURSOR_CLOUD_API_BASE}/agents/${encodeURIComponent(session.bc_id)}/runs`,
      {
        method: "POST",
        headers: {
          Authorization: basicAuthFromApiKey(apiKey),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: { text } }),
        signal: AbortSignal.timeout(55_000),
      },
    );
    const raw = await resp.text();
    if (resp.status === 409) {
      return jsonErr("agent_busy", 409);
    }
    if (!resp.ok) {
      return jsonErr(`cursor_http_${resp.status}:${raw.slice(0, 400)}`, 502);
    }

    let runId: string | null = null;
    let runStatus: string | null = null;
    try {
      const parsed = JSON.parse(raw) as {
        run?: { id?: string; status?: string };
      };
      runId = parsed.run?.id ?? null;
      runStatus = parsed.run?.status ?? null;
    } catch {
      /* keep nulls */
    }

    await auth.sb.rpc("ops_cursor_cloud_session_set_state", {
      p_id: id,
      p_state: "creating",
      p_run_status: runStatus,
      p_last_run_id: runId,
    });

    await auth.sb.rpc("ops_cursor_cloud_session_append_tools", {
      p_id: id,
      p_events: [
        {
          at: new Date().toISOString(),
          kind: "user_followup",
          summary: text.slice(0, 500),
        },
      ],
    });

    return jsonOk({
      ok: true,
      run_id: runId,
      run_status: runStatus,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
