import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { exchangeGoogleAccessFromRefresh } from "../_shared/gmailIngestion.ts";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { CALENDAR_BASE, GMAIL_BASE, googleErrorCode } from "../_shared/googleApi.ts";
import {
  aheadUntil,
  calendarListParams,
  type CalLoopOutcome,
  type CalSyncCursor,
  horizonStep,
  nextCalendarCursor,
  wantEvent,
} from "./calendarCursor.ts";
import { gmailQuery, type GmailLoopOutcome, type GmailSyncCursor, nextGmailCursor } from "./gmailCursor.ts";

const GMAIL_LIST_MAX = 500;
const EXCHANGE_TIMEOUT_MS = 25_000;
const PAGE_BUDGET_MS = 50_000;
const GMAIL_LIST = `${GMAIL_BASE}/threads`;
const CAL_LIST = `${CALENDAR_BASE}/events`;
const MSG_V = 1 as const;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "google-sync" } },
  });
}

type Connection = { id: string; user_id: string; account_email: string | null };
type Surface = "gmail" | "calendar";

async function readCursor<T>(sb: SupabaseClient, r: Connection, surface: Surface): Promise<T> {
  const { data } = await sb
    .from("ingestion_sync_cursors")
    .select("cursor")
    .eq("connection_id", r.id)
    .eq("ingestion_source", "google")
    .eq("surface", surface)
    .maybeSingle();
  return ((data?.cursor as T) ?? {}) as T;
}

async function saveCursor(sb: SupabaseClient, r: Connection, surface: Surface, cursor: GmailSyncCursor | CalSyncCursor) {
  const { error } = await sb.from("ingestion_sync_cursors").upsert(
    { user_id: r.user_id, connection_id: r.id, ingestion_source: "google", surface, cursor, updated_at: new Date().toISOString() } as never,
    { onConflict: "connection_id,ingestion_source,surface" },
  );
  if (error) console.error("[google-sync] cursor", surface, r.id, error);
}

/** Neither surface could be read: keep both cursors where they are and record why. */
async function saveFailure(sb: SupabaseClient, r: Connection, raw: string) {
  const now = new Date().toISOString();
  const err = { last_poll_at: now, last_error: raw.slice(0, 300), last_error_at: now, last_error_code: googleErrorCode(raw) };
  await saveCursor(sb, r, "gmail", { ...await readCursor<GmailSyncCursor>(sb, r, "gmail"), ...err });
  await saveCursor(sb, r, "calendar", { ...await readCursor<CalSyncCursor>(sb, r, "calendar"), ...err });
}

type CalItem = { id?: string; status?: string; start?: { dateTime?: string; date?: string } };

/** Queue the wanted events of one page; returns how many were queued. */
async function queueEvents(sb: SupabaseClient, r: Connection, items: CalItem[], until: string): Promise<number> {
  let n = 0;
  for (const ev of items) {
    // Cancelled events are queued too; on an install the worker marks the ones it has as cancelled.
    if (!ev.id || !wantEvent(ev, until)) continue;
    const { error } = await sb.rpc("ingestion_jobs_send", {
      p_message: {
        v: MSG_V,
        ingestion_source: "google",
        user_id: r.user_id,
        connection_id: r.id,
        account_email: r.account_email,
        surface: "calendar",
        job_type: "process_event",
        resource_id: ev.id,
      },
    });
    if (error) console.error("[google-sync] cal send", r.id, ev.id, error);
    else n++;
  }
  return n;
}

async function pollCalendar(sb: SupabaseClient, r: Connection, access: string, deadline: number): Promise<number> {
  const runStartedAt = new Date().toISOString();
  const cursor = await readCursor<CalSyncCursor>(sb, r, "calendar");
  const headers = { Authorization: `Bearer ${access}` };
  const until = aheadUntil(runStartedAt);
  // A calendar that has not synced yet gets a horizon; one that synced before horizons has every event.
  if (!cursor.horizon && !cursor.sync_token && !cursor.last_full_sync_at) cursor.horizon = until;

  let pageToken = cursor.next_page_token;
  let enqueued = 0;
  let outcome: CalLoopOutcome;
  while (true) {
    if (Date.now() > deadline) {
      outcome = { kind: "budget", enqueued, pageToken };
      break;
    }
    const params = calendarListParams(cursor, runStartedAt, pageToken);
    const res = await fetch(`${CAL_LIST}?${new URLSearchParams(params)}`, { headers });
    // 410: the sync token is dead. 400 with a token: Google will not use it with these parameters, for
    // example a token from before singleEvents was sent. Neither gets better by asking again.
    if (res.status === 410 || (res.status === 400 && params.syncToken)) {
      console.log("[google-sync] calendar sync token refused, full sync next run", r.id, res.status, (await res.text()).slice(0, 200));
      outcome = { kind: "expired", enqueued };
      break;
    }
    if (!res.ok) {
      const text = await res.text();
      console.error("[google-sync] calendar.list", r.id, res.status, text.slice(0, 300));
      outcome = { kind: "error", enqueued, pageToken, error: `calendar.list ${res.status}: ${text.slice(0, 200)}`, code: googleErrorCode(text) };
      break;
    }
    const page = await res.json() as { items?: CalItem[]; nextPageToken?: string; nextSyncToken?: string };
    enqueued += await queueEvents(sb, r, page.items ?? [], cursor.horizon ? until : "9999-12-31");
    pageToken = page.nextPageToken;
    if (!pageToken) {
      outcome = { kind: "complete", enqueued, syncToken: page.nextSyncToken };
      break;
    }
  }

  const next = nextCalendarCursor(cursor, outcome, runStartedAt, new Date().toISOString());

  // The full list after a dead token would queue decades of repeats again: they are already stored.
  if (outcome.kind === "expired") next.horizon ??= until;

  // Bring in the events that have come within the horizon since the last step.
  const step = outcome.kind === "complete" ? horizonStep(cursor, runStartedAt) : null;
  if (step) {
    let token: string | undefined;
    let done = false;
    while (!done && Date.now() <= deadline) {
      const q = new URLSearchParams({ maxResults: "250", singleEvents: "true", timeMin: step.from, timeMax: step.to });
      if (token) q.set("pageToken", token);
      const res = await fetch(`${CAL_LIST}?${q}`, { headers });
      if (!res.ok) {
        console.error("[google-sync] calendar horizon", r.id, res.status, (await res.text()).slice(0, 300));
        break;
      }
      const page = await res.json() as { items?: CalItem[]; nextPageToken?: string };
      enqueued += await queueEvents(sb, r, page.items ?? [], step.to);
      token = page.nextPageToken;
      done = !token;
    }
    // Not finished: the horizon stays, and the next run lists the stretch again.
    if (done) next.horizon = step.to;
  }

  await saveCursor(sb, r, "calendar", next);
  console.log(`[google-sync] calendar ${r.account_email} enqueued=${enqueued} outcome=${outcome.kind}`);
  return enqueued;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "GET" && req.method !== "POST") {
    return new Response(JSON.stringify({ error: "method" }), { status: 405, headers: { "Content-Type": "application/json" } });
  }
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  const startMs = Date.now();

  try {
    const sb = svc();
    const { data: rows, error: le } = await sb
      .from("user_provider_connections")
      .select("id, user_id, account_email")
      .eq("provider", "google")
      .is("revoked_at", null);
    if (le) {
      console.error("[google-sync] list connections", le);
      return new Response(JSON.stringify({ error: "list_connections" }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    const clientId = ((await getIntegrationSecret(sb, "google", "client_id")) ?? "").trim();
    const clientSecret = ((await getIntegrationSecret(sb, "google", "client_secret")) ?? "").trim();
    if (!clientId || !clientSecret) {
      return new Response(JSON.stringify({ error: "server_misconfig_google_oauth" }), { status: 500, headers: { "Content-Type": "application/json" } });
    }

    let totalEnqueued = 0;

    for (const row of rows ?? []) {
      const r = row as Connection;

      const cursor = await readCursor<GmailSyncCursor>(sb, r, "gmail");

      const { data: rtoken, error: rte } = await sb.rpc("integration_get_google_refresh", { p_connection_id: r.id });
      if (rte || typeof rtoken !== "string" || rtoken.length < 1) {
        console.error("[google-sync] refresh read", r.id, rte);
        await saveFailure(sb, r, rte ? `refresh token: ${rte.message}` : "invalid_grant: no refresh token stored");
        continue;
      }

      const aborter = new AbortController();
      const to = setTimeout(() => aborter.abort(), EXCHANGE_TIMEOUT_MS);
      let access: string;
      try {
        access = await exchangeGoogleAccessFromRefresh(rtoken, clientId, clientSecret, aborter.signal);
      } catch (e) {
        console.error("[google-sync] token", r.id, e);
        await saveFailure(sb, r, e instanceof Error ? e.message : String(e));
        continue;
      } finally {
        clearTimeout(to);
      }

      let pageToken: string | undefined = cursor.next_page_token;
      let enqueued = 0;
      let pagesProcessed = 0;
      // How the page loop ended. Only "complete" advances the after: watermark
      // (gmailCursor.ts, T#######); "error" keeps it so the window is retried.
      let outcome: GmailLoopOutcome | null = null;
      const gmailRunStartedAt = new Date().toISOString();

      // The after: filter does not move while a window is paginated, so a resumed
      // page token is sent with the same q it was issued for.
      const baseQ = gmailQuery(cursor, gmailRunStartedAt);

      while (true) {
        if (Date.now() - startMs > PAGE_BUDGET_MS) {
          console.log("[google-sync] time budget reached, saving page token for next run", r.id, pageToken);
          outcome = { kind: "budget", enqueued, pageToken };
          break;
        }

        const listUrl = new URL(GMAIL_LIST);
        listUrl.searchParams.set("maxResults", String(GMAIL_LIST_MAX));
        listUrl.searchParams.set("q", baseQ);
        if (pageToken) listUrl.searchParams.set("pageToken", pageToken);

        const tr = await fetch(listUrl.toString(), { headers: { Authorization: `Bearer ${access}` } });
        if (!tr.ok) {
          const tx = await tr.text();
          console.error("[google-sync] threads.list", r.id, tr.status, tx.slice(0, 300));
          outcome = { kind: "error", enqueued, pageToken, error: `threads.list ${tr.status}: ${tx.slice(0, 200)}`, code: googleErrorCode(tx) };
          break;
        }

        const tj = await tr.json() as { threads?: { id?: string }[]; nextPageToken?: string };
        const tlist = tj.threads ?? [];
        pagesProcessed++;

        for (const th of tlist) {
          if (!th.id) continue;
          const { error: se } = await sb.rpc("ingestion_jobs_send", {
            p_message: {
              v: MSG_V,
              ingestion_source: "google",
              user_id: r.user_id,
              connection_id: r.id,
              account_email: r.account_email,
              surface: "gmail",
              job_type: "process_thread",
              resource_id: th.id,
            },
          });
          if (se) {
            console.error("[google-sync] send", r.id, th.id, se);
          } else {
            enqueued++;
          }
        }

        pageToken = tj.nextPageToken;
        if (!pageToken) {
          // All pages consumed — window complete
          outcome = { kind: "complete", enqueued };
          break;
        }
      }

      totalEnqueued += enqueued;
      const now = new Date().toISOString();
      const newCursor = nextGmailCursor(
        cursor,
        outcome ?? { kind: "error", enqueued, pageToken, error: "page loop ended without an outcome" },
        gmailRunStartedAt,
        now,
      );

      await saveCursor(sb, r, "gmail", newCursor);

      console.log(`[google-sync] gmail ${r.account_email} pages=${pagesProcessed} enqueued=${enqueued} outcome=${outcome?.kind ?? "none"} more_pages=${!!newCursor.next_page_token}`);

      const deadline = startMs + PAGE_BUDGET_MS;
      if (Date.now() < deadline) totalEnqueued += await pollCalendar(sb, r, access, deadline);
    }

    return new Response(
      JSON.stringify({ ok: true, connection_count: (rows ?? []).length, enqueued: totalEnqueued }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "sync_error";
    console.error("[google-sync] fatal", msg);
    return new Response(JSON.stringify({ error: msg }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
