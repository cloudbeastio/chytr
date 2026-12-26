// GET /cockpit/api/goose/requests/[id] — service-secret status poll (§5.2).
import { gooseRequestStatus } from "@/lib/goose/engine/actor";
import { createHash, timingSafeEqual } from "node:crypto";

function secretMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVICE_NAME = process.env.GOOSE_SERVICE_NAME ?? "cockpit";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const serviceSecret = process.env.GOOSE_SERVICE_SECRET;
  if (!serviceSecret || !secretMatches(request.headers.get("x-goose-service-secret"), serviceSecret)) {
    return Response.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return Response.json({ ok: false, error: "bad_request" }, { status: 400 });
  }

  let row: Record<string, unknown>;
  try {
    row = await gooseRequestStatus(id, "service", SERVICE_NAME);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/does not exist|42883/i.test(msg)) {
      return Response.json({ ok: false, error: "runner_not_configured" }, { status: 503 });
    }
    return Response.json({ ok: false, error: "status_failed" }, { status: 503 });
  }
  if (row.found === false) {
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  return Response.json({
    request_id: row.request_id ?? id,
    status: row.status ?? "unknown",
    result: row.result ?? null,
  });
}