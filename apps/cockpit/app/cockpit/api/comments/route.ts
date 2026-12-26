import { createComment, listComments } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/comments?status=&domain=&related_type=&related_id=&limit= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  try {
    const statusParam = url.searchParams.get("status");
    const comments = await listComments(auth.sb, {
      // Explicit `all` → null (every status). Omit/default stays unread via SQL
      // default only when the client sends nothing — here we pass through.
      status: statusParam === "all" || statusParam === "" ? null : statusParam,
      domain: url.searchParams.get("domain"),
      relatedType: url.searchParams.get("related_type"),
      relatedId: url.searchParams.get("related_id"),
      limit: Number(url.searchParams.get("limit") || 100),
    });
    return jsonOk({ ok: true, comments });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type CreateBody = {
  body?: string;
  domain?: string;
  related?: { type: string; id: string }[];
};

/** POST /cockpit/api/comments */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  if (!body?.body?.trim()) return jsonErr("body required");
  try {
    const comment = await createComment(
      auth.sb,
      {
        body: body.body.trim(),
        domain: body.domain || "shared",
        related: body.related,
      },
      auth.user.id,
    );
    return jsonOk({ ok: true, comment }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
