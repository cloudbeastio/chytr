// POST /cockpit/api/goose/proposals/[id]/dismiss (T#######, design §5.3)
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { gooseRpcError, isUuid } from "@/lib/goose/server";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonErr("proposal id must be a uuid");

  const { data, error } = await auth.sb.rpc("goose_proposal_dismiss", { p_actor: null, p_id: id });
  if (error) return gooseRpcError(error, "goose_proposal_dismiss failed");

  return jsonOk({ ok: true });
}
