import { setJobRuntime } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { job_name?: string; runtime_id?: string | null };

/** POST /cockpit/api/queue/bind — set/clear job primary_runtime_id. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  const jobName = body?.job_name?.trim();
  if (!jobName) return jsonErr("job_name required");
  const runtimeId =
    body?.runtime_id != null && String(body.runtime_id).trim()
      ? String(body.runtime_id).trim()
      : null;
  try {
    await setJobRuntime(auth.sb, jobName, runtimeId);
    return jsonOk({
      ok: true,
      job_name: jobName,
      primary_runtime_id: runtimeId,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
