// GET /cockpit/api/goose/threads/[id] (T#######, design §5.3)
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { GOOSE_MESSAGE_COLUMNS, isUuid, toMessageRow } from "@/lib/goose/server";
import type { GooseMessageRow } from "@/lib/goose/contracts";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonErr("thread id must be a uuid");

  const { data: t, error: tErr } = await auth.sb
    .from("goose_threads")
    .select("id, title, status, status_reason, kind")
    .eq("id", id)
    .eq("kind", "thread")
    .maybeSingle();

  if (tErr) return jsonErr(tErr.message, 500);
  if (!t) return jsonErr("thread not found", 404);

  const [msgRes, linkRes, runRes] = await Promise.all([
    auth.sb
      .from("goose_messages")
      .select(GOOSE_MESSAGE_COLUMNS)
      .eq("thread_id", id)
      .order("created_at", { ascending: true })
      .limit(500),
    auth.sb
      .from("goose_thread_links")
      .select("link_type, link_id")
      .eq("thread_id", id),
    auth.sb
      .from("goose_runs")
      .select("id, status")
      .eq("thread_id", id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (msgRes.error) return jsonErr(msgRes.error.message, 500);
  if (linkRes.error) return jsonErr(linkRes.error.message, 500);
  if (runRes.error) return jsonErr(runRes.error.message, 500);

  const messages: GooseMessageRow[] = (msgRes.data ?? []).map(toMessageRow).filter(
    (m): m is GooseMessageRow => m !== null,
  );

  const links = (linkRes.data ?? []).map((l) => ({
    link_type: String(l.link_type),
    link_id: String(l.link_id),
  }));

  const run = runRes.data
    ? { id: String(runRes.data.id), status: String(runRes.data.status) }
    : null;

  return jsonOk({
    ok: true,
    thread: {
      id: String(t.id),
      title: typeof t.title === "string" && t.title ? t.title : "Thread",
      status: String(t.status),
      status_reason: typeof t.status_reason === "string" ? t.status_reason : null,
    },
    messages,
    links,
    run,
  });
}
