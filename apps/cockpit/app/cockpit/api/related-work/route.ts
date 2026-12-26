import {
  loadRelatedWork,
  relatedWorkMapToObject,
  type RelatedWorkRef,
} from "@/lib/relatedWork";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

type Body = { refs?: RelatedWorkRef[] };

/** POST /cockpit/api/related-work — batch open tasks/approvals/comments by ref. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  const refs = Array.isArray(body?.refs) ? body!.refs : [];
  if (refs.length > 200) {
    return jsonErr("refs max 200", 400);
  }
  try {
    const map = await loadRelatedWork(auth.sb, refs);
    return jsonOk({ ok: true, work: relatedWorkMapToObject(map) });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
