import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET — desk_page_read(overview) for role desk drawer preview (B2). */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const deskId = (id ?? "").trim().toLowerCase();
  if (!UUID_RE.test(deskId)) {
    return jsonErr("id must be a uuid", 400);
  }

  const domains = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domains.ok) {
    return jsonErr(domains.message, 500);
  }

  try {
    const { data, error } = await auth.sb.rpc("desk_page_read", {
      p_desk_id: deskId,
      p_section: "overview",
      p_cursor: null,
      p_viewer: null,
      p_allowed_domains: domains.value,
    });
    if (error) {
      if (error.code === "42883") {
        return jsonOk({
          ok: true,
          found: false,
          unavailable: ["desk_page_read"],
        });
      }
      throw new Error(error.message);
    }
    return jsonOk(data ?? { found: false });
  } catch (e) {
    console.error("[projects/desk-overview]", e);
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}