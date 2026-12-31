// Campaign members and the Resend segment (T#######): the Resend calls of newsletter-list-sync.
// Someone added by hand is looked up first and never re-subscribed. No Deno globals, so it runs in unit tests.
import { resendFetch, upsertResendContact, ResendError } from "./resendNewsletter.ts";

export type Job = { id: string; claim: string; action: "add" | "remove"; source: "hand" | "signup"; email: string; segment_id: string };
export type Outcome = { outcome: "done" | "unsubscribed" | "rate_limited" | "retry" | "failed"; contactId?: string | null; error?: string; retrySeconds?: number };
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
export type Pause = () => Promise<void>;

// pause then fetch; 429 throws ResendError with retryAfter
async function call(cfg: { apiKey: string }, pause: Pause, path: string, method: string, body?: unknown): Promise<Response> {
  await pause();
  const init: RequestInit = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await resendFetch(cfg, path, init);
  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after")) || 60;
    const e = new ResendError(429, "", "rate limit");
    Object.assign(e, { retryAfter: ra });
    throw e;
  }
  return res;
}

// add a contact by hand: never re-subscribes, never sends unsubscribed flag
export async function addByHand(cfg: { apiKey: string }, pause: Pause, email: string, segmentId: string): Promise<Outcome> {
  const get = await call(cfg, pause, `/contacts/${encodeURIComponent(email)}`, "GET");
  if (get.status === 404) {
    const post = await call(cfg, pause, "/contacts", "POST", { email, segments: [{ id: segmentId }] });
    if (post.ok) { const j = await post.json(); return { outcome: "done", contactId: j.id }; }
    if (post.status === 409) return { outcome: "retry", error: "the contact was created at the same moment" };
    throw new ResendError(post.status, await post.text(), "create contact");
  }
  if (!get.ok) throw new ResendError(get.status, await get.text(), "get contact");
  const j = await get.json();
  if (j.unsubscribed === true) return { outcome: "unsubscribed", contactId: j.id };
  // check membership before writing
  const seg = await call(cfg, pause, `/contacts/${j.id}/segments`, "GET");
  if (!seg.ok) throw new ResendError(seg.status, await seg.text(), "list segments");
  const { data = [] } = (await seg.json()) as { data?: { id: string }[] };
  if (data.some((s) => s.id === segmentId)) return { outcome: "done", contactId: j.id };
  const add = await call(cfg, pause, `/contacts/${j.id}/segments/${segmentId}`, "POST");
  if (add.ok || add.status === 409) return { outcome: "done", contactId: j.id };
  throw new ResendError(add.status, await add.text(), "add segment");
}

// remove from segment only; never touches unsubscribed flag or deletes contact
export async function removeFromSegment(cfg: { apiKey: string }, pause: Pause, email: string, segmentId: string): Promise<Outcome> {
  const res = await call(cfg, pause, `/contacts/${encodeURIComponent(email)}/segments/${segmentId}`, "DELETE");
  if (res.ok || res.status === 404) return { outcome: "done" };
  throw new ResendError(res.status, await res.text(), "remove segment");
}

// dispatch a single job and map errors to outcomes
export async function runJob(cfg: { apiKey: string }, pause: Pause, job: Job): Promise<Outcome> {
  try {
    if (job.action === "remove") return await removeFromSegment(cfg, pause, job.email, job.segment_id);
    if (job.source === "signup") {
      await pause();
      const id = await upsertResendContact(cfg, job.email, job.segment_id);
      return { outcome: "done", contactId: id };
    }
    return await addByHand(cfg, pause, job.email, job.segment_id);
  } catch (err) {
    const e = err as ResendError & { retryAfter?: number };
    if (e.status === 429) return { outcome: "rate_limited", retrySeconds: e.retryAfter ?? 60, error: (e.message || "").slice(0, 300) };
    if (e.status === 408 || (e.status !== undefined && e.status >= 500) || !(err instanceof ResendError))
      return { outcome: "retry", error: ((err as Error).message || "").slice(0, 300) };
    return { outcome: "failed", error: ((err as Error).message || "").slice(0, 300) };
  }
}

// claim a batch, process sequentially, honour rate-limit and deadline
export async function runTick(
  cfg: { apiKey: string }, rpc: Rpc, pause: Pause,
  opts: { limit?: number; deadlineMs?: number; now?: () => number } = {},
): Promise<{ claimed: number; results: Record<string, number> }> {
  const limit = opts.limit ?? 20;
  const deadlineMs = opts.deadlineMs ?? 45000;
  const now = opts.now ?? Date.now;
  const start = now();
  const results: Record<string, number> = {};

  const claim = await rpc("newsletter_list_claim", { p_limit: limit });
  if (claim.error) throw new Error(claim.error.message);
  const jobs = (claim.data ?? []) as Job[];

  let rateLimited = false;
  let rateRetry = 60;

  for (const job of jobs) {
    let outcome: Outcome;
    if (rateLimited) {
      outcome = { outcome: "rate_limited", retrySeconds: rateRetry };
    } else if (now() - start > deadlineMs) {
      outcome = { outcome: "rate_limited", retrySeconds: 1 }; // out of time, not a failed try
    } else {
      outcome = await runJob(cfg, pause, job);
      if (outcome.outcome === "rate_limited") { rateLimited = true; rateRetry = outcome.retrySeconds ?? 60; }
    }
    results[outcome.outcome] = (results[outcome.outcome] ?? 0) + 1;

    const fin = await rpc("newsletter_list_finish", {
      p_id: job.id, p_claim: job.claim, p_outcome: outcome.outcome,
      p_resend_contact_id: outcome.contactId ?? null,
      p_error: outcome.error ?? null,
      p_retry_seconds: outcome.retrySeconds ?? null,
    });
    if (fin.error) console.error(JSON.stringify({ evt: "newsletter_list_finish_failed", job: job.id, error: fin.error.message }));
  }
  return { claimed: jobs.length, results };
}

// paginate through a segment's contacts (read-only)
export async function readSegment(
  cfg: { apiKey: string }, pause: Pause, segmentId: string, maxPages = 200,
): Promise<{ id: string; email: string; unsubscribed: boolean }[]> {
  const out: { id: string; email: string; unsubscribed: boolean }[] = [];
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const q = `?segment_id=${encodeURIComponent(segmentId)}&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const res = await call(cfg, pause, `/contacts${q}`, "GET");
    if (!res.ok) throw new ResendError(res.status, await res.text(), "read segment");
    const j = await res.json();
    for (const c of j.data ?? []) out.push(c);
    if (!j.has_more) return out;
    after = j.data[j.data.length - 1]?.id;
  }
  throw new Error("the segment is too large to check");
}

// pacer: ensures calls start at least 1000/perSecond ms apart
export function pacer(perSecond: number, sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)), now = Date.now): Pause {
  const min = 1000 / perSecond;
  let last = 0;
  return async () => {
    const wait = min - (now() - last);
    if (wait > 0) await sleep(wait);
    last = now();
  };
}
