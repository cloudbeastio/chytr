import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import {
  DESK_SECTIONS,
  parseDeskSection,
  type DeskSection,
} from "@/lib/desk/deskViews";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseSectionParam(
  raw: string | null,
): { ok: true; section: DeskSection } | { ok: false; message: string } {
  if (raw == null || raw === "") {
    return { ok: true, section: "overview" };
  }
  const s = raw.trim().toLowerCase();
  if (!(DESK_SECTIONS as readonly string[]).includes(s)) {
    return {
      ok: false,
      message: "section must be overview, work, capabilities, or knowledge",
    };
  }
  return { ok: true, section: parseDeskSection(s) };
}

/** GET — desk_page_read for desk page sections (B3). */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const deskId = (id ?? "").trim().toLowerCase();
  if (!UUID_RE.test(deskId)) {
    return jsonErr("id must be a uuid", 400);
  }

  const url = new URL(request.url);
  const sectionParsed = parseSectionParam(url.searchParams.get("section"));
  if (!sectionParsed.ok) {
    return jsonErr(sectionParsed.message, 400);
  }
  const cursor = url.searchParams.get("cursor");

  const domains = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domains.ok) {
    return jsonErr(domains.message, 500);
  }

  try {
    const { data, error } = await auth.sb.rpc("desk_page_read", {
      p_desk_id: deskId,
      p_section: sectionParsed.section,
      p_cursor: cursor,
      p_viewer: null,
      p_allowed_domains: domains.value,
    });
    if (error) {
      if (error.code === "42883") {
        return jsonOk({
          found: false,
          unavailable: ["desk_page_read"],
          section: sectionParsed.section,
        });
      }
      if (error.code === "22023") {
        return jsonErr("bad_section", 400);
      }
      throw new Error(error.message);
    }
    return jsonOk(data ?? { found: false, section: sectionParsed.section });
  } catch (e) {
    console.error("[projects/page]", e);
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}