import { jsonErr, requireUser } from "@/lib/api/http";
import {
  basicAuthFromApiKey,
  CURSOR_CLOUD_API_BASE,
  type CursorCloudSessionRow,
} from "@/lib/cursorCloudApi";

/**
 * GET /cockpit/api/cursor-cloud/sessions/[id]/stream
 * Proxy Cursor run SSE. On 410 stream_expired → JSON fallback hint (Get A Run).
 * Node runtime (fetch stream).
 */
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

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
    const runId = session.last_run_id;
    if (!runId) {
      return jsonErr("no_run_id", 404);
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

    const url = new URL(request.url);
    const lastEventId = url.searchParams.get("lastEventId");
    const streamUrl =
      `${CURSOR_CLOUD_API_BASE}/agents/${encodeURIComponent(session.bc_id)}` +
      `/runs/${encodeURIComponent(runId)}/stream` +
      (lastEventId ? `?lastEventId=${encodeURIComponent(lastEventId)}` : "");

    const upstream = await fetch(streamUrl, {
      method: "GET",
      headers: {
        Authorization: basicAuthFromApiKey(apiKey),
        Accept: "text/event-stream",
      },
    });

    if (upstream.status === 410) {
      // G12: stop SSE retry; fall back to Get A Run.
      const getRun = await fetch(
        `${CURSOR_CLOUD_API_BASE}/agents/${encodeURIComponent(session.bc_id)}` +
          `/runs/${encodeURIComponent(runId)}`,
        {
          method: "GET",
          headers: { Authorization: basicAuthFromApiKey(apiKey) },
        },
      );
      const runBody = await getRun.text();
      return new Response(
        JSON.stringify({
          ok: false,
          error: "stream_expired",
          run: (() => {
            try {
              return JSON.parse(runBody);
            } catch {
              return { raw: runBody.slice(0, 2000) };
            }
          })(),
        }),
        {
          status: 410,
          headers: {
            "Content-Type": "application/json",
            "X-Cursor-Stream-Retention-Seconds":
              upstream.headers.get("X-Cursor-Stream-Retention-Seconds") ?? "",
          },
        },
      );
    }

    if (!upstream.ok || !upstream.body) {
      // L4: the upstream body can carry internal detail — log it, return a generic error.
      const t = await upstream.text().catch(() => "");
      console.error(
        "[cursor-cloud/stream] upstream error",
        upstream.status,
        t.slice(0, 2000),
      );
      return jsonErr(`cursor_stream_${upstream.status}`, 502);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
