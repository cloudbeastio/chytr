import {
  issueApiToken,
  listApiTokens,
  listPatAllowedScopes,
  type PatTtlPreset,
} from "@/lib/cbmain";
import { listPermissionSets } from "@/lib/permissionSets";
import { workspaceIdForPatIssue } from "@/lib/patWorkspace";
import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";

const TTL = new Set<PatTtlPreset>(["1h", "24h", "7d", "30d", "forever"]);

/** GET /cockpit/api/tokens — list PATs + scopes + active permission sets. */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const [tokens, scopes, permissionSets] = await Promise.all([
      listApiTokens(auth.sb),
      listPatAllowedScopes(auth.sb),
      listPermissionSets(auth.sb, false),
    ]);
    return jsonOk({ ok: true, tokens, scopes, permissionSets });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type IssueBody = {
  name?: string;
  scopes?: string[];
  setIds?: string[];
  ttlPreset?: string;
  workspace_id?: unknown;
};

/** POST /cockpit/api/tokens — issue PAT (plaintext once). */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<IssueBody>(request);
  if (body?.workspace_id !== undefined) return jsonErr("workspace_id_forbidden");
  const name = body?.name?.trim() || "";
  if (!name) return jsonErr("name required");
  const scopes = Array.isArray(body?.scopes)
    ? body!.scopes!.filter((s): s is string => typeof s === "string")
    : [];
  const setIds = Array.isArray(body?.setIds)
    ? body!.setIds!.filter((s): s is string => typeof s === "string")
    : [];
  const ttlPreset = (body?.ttlPreset || "7d") as PatTtlPreset;
  if (!TTL.has(ttlPreset)) return jsonErr("invalid ttlPreset");
  const ws = await workspaceIdForPatIssue(
    auth.sb,
    auth.user.id,
    request.headers.get("x-workspace"),
  );
  if (!ws.ok) return jsonErr(ws.error, ws.status);
  try {
    const token = await issueApiToken(auth.sb, {
      name,
      scopes,
      setIds,
      ttlPreset,
      workspaceId: ws.workspaceId,
    });
    return jsonOk({ ok: true, token }, { status: 201 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 42501-class refusals (scope cap, admin-set guard) are authorization, not input errors.
    return jsonErr(msg, /pat scope cap|pat admin set|permission denied/i.test(msg) ? 403 : 400);
  }
}
