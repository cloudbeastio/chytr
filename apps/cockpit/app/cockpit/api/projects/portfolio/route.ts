import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import {
  normalizePortfolioHealthLabel,
  parsePortfolioListPayload,
  type PortfolioFilters,
  PORTFOLIO_HEALTH_LABELS,
} from "@/lib/portfolio/types";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;

function parseOptionalUuid(
  raw: string | null,
  name: string,
): { ok: true; value?: string } | { ok: false; message: string } {
  if (raw == null || raw === "") return { ok: true };
  const v = raw.trim().toLowerCase();
  if (!UUID_RE.test(v)) {
    return { ok: false, message: `${name} must be a uuid` };
  }
  return { ok: true, value: v };
}

function parseIsoDate(
  raw: string | null,
  name: string,
): { ok: true; value?: string } | { ok: false; message: string } {
  if (raw == null || raw === "") return { ok: true };
  const v = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) {
    return { ok: false, message: `${name} must be an ISO date` };
  }
  return { ok: true, value: v };
}

function parseBoolParam(raw: string | null): boolean | undefined {
  if (raw == null || raw === "") return undefined;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return undefined;
}

function parseFilters(
  sp: URLSearchParams,
): { ok: true; filters: PortfolioFilters } | { ok: false; message: string } {
  const filters: PortfolioFilters = {};

  const client = parseOptionalUuid(sp.get("client_account_id"), "client_account_id");
  if (!client.ok) return client;
  if (client.value) filters.client_account_id = client.value;

  const lead = parseOptionalUuid(sp.get("lead_desk_id"), "lead_desk_id");
  if (!lead.ok) return lead;
  if (lead.value) filters.lead_desk_id = lead.value;

  const specialist = parseOptionalUuid(
    sp.get("specialist_runtime_id"),
    "specialist_runtime_id",
  );
  if (!specialist.ok) return specialist;
  if (specialist.value) filters.specialist_runtime_id = specialist.value;

  const dueAfter = parseIsoDate(sp.get("due_after"), "due_after");
  if (!dueAfter.ok) return dueAfter;
  if (dueAfter.value) filters.due_after = dueAfter.value;

  const dueBefore = parseIsoDate(sp.get("due_before"), "due_before");
  if (!dueBefore.ok) return dueBefore;
  if (dueBefore.value) filters.due_before = dueBefore.value;

  const needsDecision = parseBoolParam(sp.get("needs_viewer_decision"));
  if (needsDecision === true) filters.needs_viewer_decision = true;

  const healthRaw = sp.get("health");
  if (healthRaw) {
    const h = normalizePortfolioHealthLabel(healthRaw);
    if (!(PORTFOLIO_HEALTH_LABELS as readonly string[]).includes(h)) {
      return { ok: false, message: "health must be blocked, at_risk, on_track, or unknown" };
    }
    filters.health = h;
  }

  const classification = sp.get("classification");
  if (classification?.trim()) {
    filters.classification = classification.trim();
  }

  if (parseBoolParam(sp.get("include_closed")) === true) {
    filters.include_closed = true;
  }

  const q = sp.get("q");
  if (q?.trim()) filters.q = q.trim();

  return { ok: true, filters };
}

function mapRpcError(error: { code?: string; message?: string } | null): {
  message: string;
  status: number;
} {
  const message = error?.message || "cockpit_portfolio_list failed";
  if (error?.code === "42501") return { message, status: 403 };
  if (error?.code === "22023" || /invalid|limit|cursor/i.test(message)) {
    return { message, status: 400 };
  }
  return { message, status: 500 };
}

/** GET /cockpit/api/projects/portfolio — batched portfolio read (§4.1). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const sp = new URL(request.url).searchParams;
  const parsedFilters = parseFilters(sp);
  if (!parsedFilters.ok) {
    return jsonErr(parsedFilters.message, 400);
  }

  const limitRaw = sp.get("limit");
  let p_limit = DEFAULT_LIMIT;
  if (limitRaw != null && limitRaw !== "") {
    const n = Number.parseInt(limitRaw, 10);
    if (!Number.isFinite(n) || n < MIN_LIMIT || n > MAX_LIMIT) {
      return jsonErr(`limit must be between ${MIN_LIMIT} and ${MAX_LIMIT}`, 400);
    }
    p_limit = n;
  }

  const cursor = sp.get("cursor");
  const p_cursor = cursor && cursor.trim() ? cursor.trim() : null;

  const domainsResult = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domainsResult.ok) {
    return jsonErr(domainsResult.message || "allowed_domains_unavailable", 500);
  }

  const { data, error } = await auth.sb.rpc("cockpit_portfolio_list", {
    p_filters: parsedFilters.filters,
    p_limit,
    p_cursor,
    p_viewer: null,
    p_allowed_domains: domainsResult.value,
  });
  if (error) {
    const mapped = mapRpcError(error);
    return jsonErr(mapped.message, mapped.status);
  }

  const payload = parsePortfolioListPayload(data);
  if (!payload) {
    return jsonErr("invalid cockpit_portfolio_list response", 500);
  }

  return jsonOk(payload);
}