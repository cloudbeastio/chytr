import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { listTaskTags } from "@/lib/workflows";

/** GET /cockpit/api/task-tags — tag catalog for New/Edit task. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const tags = await listTaskTags(auth.sb);
    return jsonOk({ ok: true, tags });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
