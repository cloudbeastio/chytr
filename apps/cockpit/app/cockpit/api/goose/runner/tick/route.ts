// POST /cockpit/api/goose/runner/tick (T#######, design §5.1, §6.1, §6.5; F13).
// Called by pg_net from cb-main (goose_runner_kick), never by a browser. Authenticated by a shared
// secret. Reads ONE queue message, claims its run, answers 202, and runs ONE segment in after().
// State, queue, leases and schedule stay in cb-main; this route only executes the segment.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { gooseRequestQueue, gooseRunQueue } from "@/lib/goose/engine/actor";
import { buildRequestResult, executeGooseRequestSegment } from "@/lib/goose/engine/request";
import { LEASE_SECONDS, runSegment } from "@/lib/goose/engine/runner";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Constant-time compare. Hashing first gives equal lengths without leaking the secret's length. */
function secretMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function secondsUntil(iso: unknown, nowMs: number, fallback: number): number {
  const t = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return fallback;
  return Math.min(86400, Math.max(5, Math.ceil((t - nowMs) / 1000)));
}

function secondsUntilUtcMidnight(nowMs: number): number {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - nowMs) / 1000));
}

type ClaimAction = { action: "run" } | { action: "delete" } | { action: "set_vt"; seconds: number };

/** What to do with the queue message for each claim result (design §6.5 table). */
function claimAction(claim: Record<string, unknown>, nowMs: number): ClaimAction {
  if (claim.claimed === true) return { action: "run" };
  const reason = typeof claim.reason === "string" ? claim.reason : "";
  switch (reason) {
    case "not_due": {
      // Never delete a not-due message (B2): it must come back when the run is due.
      const retry = claim.retry_in_seconds;
      const seconds = typeof retry === "number" && retry > 0 ? Math.ceil(retry) : secondsUntil(claim.next_attempt_at, nowMs, 60);
      return { action: "set_vt", seconds };
    }
    case "held:concurrency":
      return { action: "set_vt", seconds: 60 };
    case "held:daily_budget":
      return { action: "set_vt", seconds: secondsUntil(claim.next_attempt_at, nowMs, secondsUntilUtcMidnight(nowMs)) };
    case "already_running":
    case "terminal":
    case "thread_cancelled":
      return { action: "delete" };
    default:
      // Unknown refusal: keep the message and look again in a minute.
      return { action: "set_vt", seconds: 60 };
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!secretMatches(request.headers.get("x-goose-runner-secret"), process.env.GOOSE_RUNNER_SECRET)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  try {
    const queue = gooseRunQueue();
    const job = await queue.readJob(LEASE_SECONDS);
    if (!job) {
      const reqQueue = gooseRequestQueue();
      const reqJob = await reqQueue.readJob(LEASE_SECONDS);
      if (!reqJob) return Response.json({ ok: true, accepted: false, reason: "empty" });

      const worker = randomUUID();
      after(async () => {
        const finishFailed = async (holdReason: string) => {
          const result = buildRequestResult({ outcome: "failed", hold_reason: holdReason });
          await reqQueue
            .finish(reqJob.requestId, "failed", result as unknown as Record<string, unknown>, {})
            .catch(() => {});
        };
        try {
          if (reqJob.readCt > 8) {
            await finishFailed("poison_message");
            await reqQueue.deleteJob(reqJob.msgId);
            return;
          }
          const start = await reqQueue.start(reqJob.requestId, worker, 120);
          if (start.ok === false) {
            const err = typeof start.error === "string" ? start.error : "not_claimable";
            if (err === "expired") {
              await finishFailed("expired");
            }
            await reqQueue.deleteJob(reqJob.msgId);
            return;
          }
          const question = typeof start.question === "string" ? start.question : "";
          const intent = (typeof start.intent === "string" ? start.intent : "ask") as
            | "ask"
            | "plan"
            | "investigate"
            | "brief";
          const exec = await executeGooseRequestSegment({
            requestId: reqJob.requestId,
            question,
            intent,
            startRow: start,
          });
          await reqQueue.finish(reqJob.requestId, exec.status, exec.result as unknown as Record<string, unknown>, {});
          await reqQueue.deleteJob(reqJob.msgId);
        } catch (e) {
          console.error("[goose/runner] request segment crashed", reqJob.requestId, e instanceof Error ? e.message : e);
          await finishFailed("segment_crash");
          await reqQueue.deleteJob(reqJob.msgId).catch(() => {});
        }
      });
      return Response.json({ ok: true, accepted: true, request_id: reqJob.requestId }, { status: 202 });
    }
    const { msgId, runId } = job;
    if (!runId) {
      await queue.deleteJob(msgId);
      return Response.json({ ok: true, accepted: false, reason: "bad_message" });
    }

    const worker = randomUUID();
    const claim = await queue.claim(runId, worker, LEASE_SECONDS);
    const act = claimAction(claim, Date.now());
    const reason = typeof claim.reason === "string" ? claim.reason : "refused";
    if (act.action === "delete") {
      await queue.deleteJob(msgId);
      return Response.json({ ok: true, accepted: false, reason, run_id: runId });
    }
    if (act.action === "set_vt") {
      await queue.setVt(msgId, act.seconds);
      return Response.json({ ok: true, accepted: false, reason, run_id: runId, retry_in: act.seconds });
    }

    const run = await queue.run(runId);
    if (!run) {
      await queue.deleteJob(msgId);
      return Response.json({ ok: true, accepted: false, reason: "run_missing", run_id: runId });
    }

    // One segment, after the 202. The message is kept until the run is finished for this segment
    // (design §6.5 "claimed"); on a lost lease it is left to reappear after its visibility timeout.
    after(async () => {
      try {
        const result = await runSegment(run, worker);
        if (result.finished) await queue.deleteJob(msgId);
      } catch (e) {
        console.error("[goose/runner] segment crashed", runId, e instanceof Error ? e.message : e);
      }
    });
    return Response.json({ ok: true, accepted: true, run_id: runId }, { status: 202 });
  } catch (e) {
    console.error("[goose/runner] tick failed", e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: "queue_unavailable" }, { status: 503 });
  }
}
