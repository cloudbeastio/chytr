import {
  DOMAIN_COLOR_RE,
  DomainAdminError,
  listDomains,
  setDomainArchived,
  updateDomain,
} from "@/lib/domains";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function statusFor(e: unknown): number {
  const code = e instanceof DomainAdminError ? e.code : undefined;
  const msg = e instanceof Error ? e.message : String(e);
  if (
    code === "42501" ||
    /permission denied|insufficient_privilege|not authorized|owner or admin required/i.test(msg)
  ) {
    return 403;
  }
  // RPC validation RAISE (P0001), duplicate code (23505), CHECK (23514) → caller error.
  if (code === "P0001" || code === "23505" || code === "23514") return 400;
  return 500;
}

type PatchBody = {
  label?: string;
  initial?: string | null;
  color?: string;
  sort_order?: number;
  archived?: boolean;
};

/**
 * PATCH /cockpit/api/domains/[code] — label/initial/color/sort_order via
 * domain_update (code is immutable) and/or archived via domain_set_archived.
 * domain_update takes the full field set, so omitted fields are filled from
 * the current row.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ code: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { code: rawCode } = await ctx.params;
  const code = decodeURIComponent(rawCode || "").trim();
  if (!code) return jsonErr("code required");
  const body = await readJson<PatchBody>(request);
  if (!body) return jsonErr("body required");

  const touchesFields =
    body.label !== undefined ||
    body.initial !== undefined ||
    body.color !== undefined ||
    body.sort_order !== undefined;
  const touchesArchive = typeof body.archived === "boolean";
  if (!touchesFields && !touchesArchive) return jsonErr("nothing to update");
  if (body.color !== undefined && !DOMAIN_COLOR_RE.test(body.color.trim())) {
    return jsonErr("color must be #rrggbb");
  }
  if (body.label !== undefined && !body.label.trim()) {
    return jsonErr("label required");
  }

  try {
    if (touchesFields) {
      const cur = (await listDomains(auth.sb, true)).find((d) => d.code === code);
      if (!cur) return jsonErr(`unknown domain: ${code}`, 404);
      await updateDomain(auth.sb, {
        code,
        label: body.label !== undefined ? body.label.trim() : cur.label,
        initial:
          body.initial !== undefined ? body.initial?.trim() || null : cur.initial,
        color: body.color !== undefined ? body.color.trim() : cur.color,
        sort_order:
          Number.isFinite(body.sort_order) ? Number(body.sort_order) : cur.sort_order,
      });
    }
    if (touchesArchive) {
      await setDomainArchived(auth.sb, code, body.archived as boolean);
    }
    return jsonOk({ ok: true });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), statusFor(e));
  }
}
