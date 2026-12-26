import {
  createDomain,
  DOMAIN_CODE_RE,
  DOMAIN_COLOR_RE,
  DomainAdminError,
  listDomains,
  RESERVED_DOMAIN_CODES,
} from "@/lib/domains";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/** 42501 (owner/admin gate in domain_* RPCs) → 403; RPC validation → 400; else 500. */
function domainStatusFor(e: unknown): number {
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

/** GET /cockpit/api/domains[?archived=1] — catalog ordered by sort_order, code. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const includeArchived =
    new URL(request.url).searchParams.get("archived") === "1";
  try {
    const items = await listDomains(auth.sb, includeArchived);
    return jsonOk({ ok: true, items });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), domainStatusFor(e));
  }
}

type CreateBody = {
  code?: string;
  label?: string;
  initial?: string | null;
  color?: string;
  sort_order?: number;
};

/** POST /cockpit/api/domains — create (domain_create RPC; owner/admin only). */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const code = body?.code?.trim() || "";
  const label = body?.label?.trim() || "";
  const color = body?.color?.trim() || "";
  if (!code) return jsonErr("code required");
  if (!DOMAIN_CODE_RE.test(code)) {
    return jsonErr("code must match ^[A-Za-z][A-Za-z0-9_-]{0,15}$");
  }
  if ((RESERVED_DOMAIN_CODES as readonly string[]).includes(code.toLowerCase())) {
    return jsonErr(`code "${code}" is reserved`);
  }
  if (!label) return jsonErr("label required");
  if (!DOMAIN_COLOR_RE.test(color)) return jsonErr("color must be #rrggbb");
  try {
    await createDomain(auth.sb, {
      code,
      label,
      initial: body?.initial?.trim() || null,
      color,
      sort_order: Number.isFinite(body?.sort_order) ? Number(body!.sort_order) : 100,
    });
    return jsonOk({ ok: true }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), domainStatusFor(e));
  }
}
