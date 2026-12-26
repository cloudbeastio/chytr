import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { exchangeGoogleAccessFromRefresh } from "../_shared/gmailIngestion.ts";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { gmailQuery, type GmailLoopOutcome, type GmailSyncCursor, nextGmailCursor } from "./gmailCursor.ts";

const GMAIL_LIST_MAX = 500;
const CAL_LIST_MAX = 250;
const EXCHANGE_TIMEOUT_MS = 25_000;
const PAGE_BUDGET_MS = 50_000;
const GMAIL_LIST = "https://gmail.googleapis.com/gmail/v1/users/me/threads";
const CAL_LIST = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
// Go back 2 years on first calendar sync to capture historical events
const CAL_INITIAL_TIME_MIN = new Date(Date.now() - 2 * 365 * 24 * 60 * 60 * 1000).toISOString();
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

type CalSyncCursor = {
  last_poll_at?: string;
  last_full_sync_at?: string;
  next_page_token?: string;
  sync_token?: string; // Google Calendar incremental sync token
  enqueued?: number;
};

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
      const r = row as { id: string; user_id: string; account_email: string | null };

      // Load existing cursor
      const { data: cursorRow } = await sb
        .from("ingestion_sync_cursors")
        .select("cursor")
        .eq("connection_id", r.id)
        .eq("ingestion_source", "google")
        .eq("surface", "gmail")
        .maybeSingle();
      const cursor: GmailSyncCursor = (cursorRow?.cursor as GmailSyncCursor) ?? {};

      const { data: rtoken, error: rte } = await sb.rpc("integration_get_google_refresh", { p_connection_id: r.id });
      if (rte || typeof rtoken !== "string" || rtoken.length < 1) {
        console.error("[google-sync] refresh read", r.id, rte);
        continue;
      }

      const aborter = new AbortController();
      const to = setTimeout(() => aborter.abort(), EXCHANGE_TIMEOUT_MS);
      let access: string;
      try {
        access = await exchangeGoogleAccessFromRefresh(rtoken, clientId, clientSecret, aborter.signal);
      } catch (e) {
        console.error("[google-sync] token", r.id, e);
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

      // The after: filter comes from the watermark alone, which does not move
      // while a window is paginated, so a resumed page token is sent with the
      // same q it was issued for.
      const baseQ = gmailQuery(cursor);

      while (true) {
        if (Date.now() - startMs > PAGE_BUDGET_MS) {
          console.log("[google-sync] time budget reached, saving page token for next run", r.id, pageToken);
          outcome = { kind: "budget", enqueued, pageToken };
          break;
        }

        const listUrl = new URL(GMAIL_LIST);
        listUrl.searchParams.set("maxResults", String(GMAIL_LIST_MAX));
        if (baseQ) listUrl.searchParams.set("q", baseQ);
        if (pageToken) listUrl.searchParams.set("pageToken", pageToken);

        const tr = await fetch(listUrl.toString(), { headers: { Authorization: `Bearer ${access}` } });
        if (!tr.ok) {
          const tx = await tr.text();
          console.error("[google-sync] threads.list", r.id, tr.status, tx.slice(0, 300));
          outcome = { kind: "error", enqueued, pageToken, error: `threads.list ${tr.status}: ${tx.slice(0, 200)}` };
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

      const { error: cee } = await sb.from("ingestion_sync_cursors").upsert(
        { user_id: r.user_id, connection_id: r.id, ingestion_source: "google", surface: "gmail", cursor: newCursor, updated_at: now } as never,
        { onConflict: "connection_id,ingestion_source,surface" },
      );
      if (cee) console.error("[google-sync] cursor", r.id, cee);

      console.log(`[google-sync] gmail ${r.account_email} pages=${pagesProcessed} enqueued=${enqueued} outcome=${outcome?.kind ?? "none"} more_pages=${!!newCursor.next_page_token}`);

      // ── Calendar polling ──────────────────────────────────────────────────
      if (Date.now() - startMs < PAGE_BUDGET_MS) {
        const { data: calCursorRow } = await sb
          .from("ingestion_sync_cursors")
          .select("cursor")
          .eq("connection_id", r.id)
          .eq("ingestion_source", "google")
          .eq("surface", "calendar")
          .maybeSingle();
        const calCursor: CalSyncCursor = (calCursorRow?.cursor as CalSyncCursor) ?? {};

        let calPageToken: string | undefined = calCursor.next_page_token;
        let calSyncToken: string | undefined = calCursor.sync_token;
        let calEnqueued = 0;
        let calPagesProcessed = 0;
        let nextCalSyncToken: string | undefined;
        let nextCalPageToken: string | undefined;
        let calFullSyncDone = false;

        while (true) {
          if (Date.now() - startMs > PAGE_BUDGET_MS) {
            nextCalPageToken = calPageToken;
            break;
          }

          const calUrl = new URL(CAL_LIST);
          calUrl.searchParams.set("maxResults", String(CAL_LIST_MAX));

          if (calSyncToken && !calPageToken) {
            // Incremental sync
            calUrl.searchParams.set("syncToken", calSyncToken);
          } else {
            // Full sync page
            calUrl.searchParams.set("singleEvents", "true");
            calUrl.searchParams.set("orderBy", "updated");
            calUrl.searchParams.set("timeMin", CAL_INITIAL_TIME_MIN);
            if (calPageToken) calUrl.searchParams.set("pageToken", calPageToken);
          }

          const cr = await fetch(calUrl.toString(), { headers: { Authorization: `Bearer ${access}` } });

          if (!cr.ok) {
            if (cr.status === 410) {
              // Sync token expired — reset and do full sync next invocation
              console.log("[google-sync] calendar sync token expired, resetting", r.id);
              calSyncToken = undefined;
              calPageToken = undefined;
              nextCalSyncToken = undefined;
              nextCalPageToken = undefined;
            } else {
              const ctx = await cr.text();
              console.error("[google-sync] calendar.list", r.id, cr.status, ctx.slice(0, 300));
            }
            break;
          }

          const cj = await cr.json() as {
            items?: { id?: string; status?: string }[];
            nextPageToken?: string;
            nextSyncToken?: string;
          };
          calPagesProcessed++;

          for (const ev of cj.items ?? []) {
            if (!ev.id) continue;
            // Enqueue even cancelled events so the worker can clean up if needed
            const { error: se } = await sb.rpc("ingestion_jobs_send", {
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
            if (se) {
              console.error("[google-sync] cal send", r.id, ev.id, se);
            } else {
              calEnqueued++;
            }
          }

          calPageToken = cj.nextPageToken;
          if (!calPageToken) {
            nextCalSyncToken = cj.nextSyncToken;
            calFullSyncDone = true;
            break;
          }
        }

        totalEnqueued += calEnqueued;
        const calNow = new Date().toISOString();
        const newCalCursor: CalSyncCursor = {
          last_poll_at: calNow,
          enqueued: calEnqueued,
          next_page_token: nextCalPageToken,
          sync_token: nextCalSyncToken ?? calCursor.sync_token,
          ...(calFullSyncDone ? { last_full_sync_at: calNow } : {}),
          ...((!calFullSyncDone && calCursor.last_full_sync_at) ? { last_full_sync_at: calCursor.last_full_sync_at } : {}),
        };

        const { error: ccee } = await sb.from("ingestion_sync_cursors").upsert(
          { user_id: r.user_id, connection_id: r.id, ingestion_source: "google", surface: "calendar", cursor: newCalCursor, updated_at: calNow } as never,
          { onConflict: "connection_id,ingestion_source,surface" },
        );
        if (ccee) console.error("[google-sync] cal cursor", r.id, ccee);

        console.log(`[google-sync] calendar ${r.account_email} pages=${calPagesProcessed} enqueued=${calEnqueued} sync_token=${!!nextCalSyncToken}`);
      }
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
