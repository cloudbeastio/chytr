// POST /cockpit/api/goose/requests — service-secret authenticated Goose request enqueue (§5.2).
import { gooseRequestEnqueue, gooseRequestQueue, gooseRequestStatus } from "@/lib/goose/engine/actor";
import {
  executeGooseRequestSegment,
  INLINE_WAIT_MS,
  requestJsonForEnqueue,
  validateGooseRequestBody,
} from "@/lib/goose/engine/request";
import { after } from "next/server";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

function secretMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const SERVICE_NAME = process.env.GOOSE_SERVICE_NAME ?? "cockpit";

function errorStatus(code: string): number {
  switch (code) {
    case "bad_request":
      return 400;
    case "out_of_scope":
      return 403;
    case "budget_exhausted":
      return 429;
    case "runner_not_configured":
      return 503;
    default:
      return 500;
  }
}

export async function POST(request: Request): Promise<Response> {
  const serviceSecret = process.env.GOOSE_SERVICE_SECRET;
  if (!serviceSecret || !secretMatches(request.headers.get("x-goose-service-secret"), serviceSecret)) {
    return Response.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ ok: false, error: "bad_request" }, { status: 400 });
  }

  const validated = validateGooseRequestBody(raw);
  if (!validated.ok) {
    return Response.json({ ok: false, error: validated.error, detail: validated.detail }, { status: 400 });
  }

  let row: Record<string, unknown>;
  try {
    row = await gooseRequestEnqueue({
      principalKind: "service",
      principalId: SERVICE_NAME,
      viewerUserId: null,
      actorRuntimeId: null,
      request: requestJsonForEnqueue(validated.normalized),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/does not exist|42883/i.test(msg)) {
      return Response.json({ ok: false, error: "runner_not_configured" }, { status: 503 });
    }
    return Response.json({ ok: false, error: "enqueue_failed" }, { status: 503 });
  }
  if (row.ok === false) {
    const err = typeof row.error === "string" ? row.error : "enqueue_failed";
    return Response.json({ ok: false, error: err }, { status: errorStatus(err) });
  }

  const requestId = typeof row.request_id === "string" ? row.request_id : "";
  const status = typeof row.status === "string" ? row.status : "queued";
  if (!requestId) {
    return Response.json({ ok: false, error: "enqueue_failed" }, { status: 503 });
  }

  if (status === "answered" || status === "held" || status === "failed") {
    return Response.json({ request_id: requestId, status, result: row.result ?? null });
  }

  const deadline = Date.now() + INLINE_WAIT_MS;
  let inlineStatus = status;
  let inlineResult: unknown = null;

  const worker = randomUUID();
  const reqQueue = gooseRequestQueue();
  after(async () => {
    try {
      const startRow = await reqQueue.start(requestId, worker, 120);
      if (startRow.ok === false) return;
      const exec = await executeGooseRequestSegment({
        requestId,
        question: validated.normalized.question,
        intent: validated.normalized.intent,
        startRow: startRow as Record<string, unknown>,
      });
      await reqQueue.finish(requestId, exec.status, exec.result as unknown as Record<string, unknown>, {});
    } catch (e) {
      console.error("[goose/requests] inline run failed", requestId, e instanceof Error ? e.message : e);
    }
  });

  while (Date.now() < deadline) {
    const stRow = await gooseRequestStatus(requestId, "service", SERVICE_NAME);
    if (stRow.found === false) break;
    inlineStatus = typeof stRow.status === "string" ? stRow.status : inlineStatus;
    inlineResult = stRow.result ?? inlineResult;
    if (inlineStatus === "answered" || inlineStatus === "held" || inlineStatus === "failed") {
      return Response.json({ request_id: requestId, status: inlineStatus, result: inlineResult });
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  return Response.json({ request_id: requestId, status: inlineStatus });
}