/**
 * cockpit-api: authenticated read+write for the CB Cockpit surface.
 * Actions: cockpit_get, feedback_create, notification_resolve, redirect_info.
 *
 * Auth: caller must provide a valid user Bearer token. We validate via
 * anon createClient getUser() before any service_role reads/writes.
 */

import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { isOAuthClientToken, OAUTH_CLIENT_TOKEN_REJECTED } from "../_shared/userAuth.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

type ActionBody = {
  action?: string;
  item_type?: string;
  item_id?: string;
  verdict?: string;
  note?: string;
  title?: string;
  source_path?: string;
  wiki_source_path?: string;
  approval_id?: string;
  id?: string;
  status?: string;
  kind?: string;
  record_table?: string;
  record_id?: string;
  metadata?: Record<string, unknown>;
  job_name?: string;
  runtime_id?: string | null;
  dry_run?: boolean;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  // New secret-key system may inject sb_secret_* as SERVICE_ROLE_KEY.
  const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ??
    "";
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
    "";

  if (!SUPABASE_URL || !SERVICE_ROLE || !ANON_KEY) {
    return json({ error: "missing_env" }, 500);
  }

  // ── redirect_info needs no auth ────────────────────────────────────────────
  let body: ActionBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const action = body.action ?? "";
  if (action === "redirect_info") {
    return json({ cockpit: true });
  }

  // ── Validate user JWT ──────────────────────────────────────────────────────
  const authHeader = req.headers.get("authorization") ?? "";
  const userToken = authHeader.replace(/^bearer\s+/i, "").trim();
  if (!userToken) return json({ error: "unauthorized" }, 401);

  const userSb = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${userToken}` } },
  });

  const { data: userData, error: userErr } = await userSb.auth.getUser(userToken);
  if (userErr || !userData?.user?.id) return json({ error: "unauthorized" }, 401);
  // H8: OAuth-client (MCP connector) tokens are valid user JWTs but must not be
  // honoured as a first-party Cockpit session — see ../_shared/userAuth.ts.
  if (isOAuthClientToken(userToken)) return json(OAUTH_CLIENT_TOKEN_REJECTED, 403);
  const userId = userData.user.id;

  const serviceSb = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // Read path: validate user, then run cockpit_data as service_role with p_owner_user_id.
    // Avoids browser→PostgREST JWT/publishable-key quirks that returned empty panels.
    if (action === "cockpit_get") {
      const { data, error } = await serviceSb.rpc("cockpit_data", {
        p_owner_user_id: userId,
      });
      if (error) throw error;
      const payload = (data ?? {}) as Record<string, unknown>;

      // Attach pending guidance keyed for per-card open/related panels.
      // W3-C (2026-07-29): guidance now lives on the comments spine
      // (public.comments + comment_links, 20260719173000) — the deprecated
      // cockpit_feedback table is no longer read here (it drops at cutover,
      // schema plan A5). Rows are shaped to the legacy guidance wire shape so
      // the (deprecated) cockpit-pages panel keeps rendering.
      const { data: commentRows, error: gErr } = await serviceSb
        .from("comments")
        .select("id, created_at, body, status, domain")
        .eq("owner_user_id", userId)
        .eq("status", "unread")
        .order("created_at", { ascending: false })
        .limit(200);
      if (gErr) throw gErr;

      const commentIds = (commentRows ?? []).map((r) => r.id);
      const linkByComment: Record<string, { related_type?: string; related_id?: string }> = {};
      if (commentIds.length) {
        const { data: linkRows } = await serviceSb
          .from("comment_links")
          .select("comment_id, related_type, related_id")
          .in("comment_id", commentIds);
        for (const l of linkRows ?? []) {
          const key = String(l.comment_id);
          if (!linkByComment[key]) {
            linkByComment[key] = { related_type: l.related_type, related_id: l.related_id };
          }
        }
      }

      const pending = (commentRows ?? []).map((c) => {
        const link = linkByComment[String(c.id)] ?? {};
        return {
          id: c.id,
          created_at: c.created_at,
          kind: "guidance",
          item_type: link.related_type ?? "comment",
          item_id: link.related_id ?? String(c.id),
          verdict: "noted",
          note: c.body,
          title: null,
          source_path: null,
          wiki_source_path: null,
          status: "pending", // legacy wire vocab; comments-side status is 'unread'
          metadata: { domain: c.domain },
        };
      });
      const byItem: Record<string, unknown[]> = {};
      for (const row of pending) {
        const key = `${row.item_type}:${row.item_id}`;
        if (!byItem[key]) byItem[key] = [];
        byItem[key].push(row);
      }
      payload.guidance = {
        pending_count: pending.length,
        pending,
        by_item: byItem,
      };

      // Enrich Queue with per-job runtime binds + recent heartbeat_runs (S2/S6).
      try {
        const asJsonArray = (raw: unknown): unknown[] => {
          if (Array.isArray(raw)) return raw;
          if (typeof raw === "string") {
            try {
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          }
          return [];
        };

        const { data: runtimeList } = await serviceSb.rpc("ops_agent_runtime_list", {
          p_owner_user_id: userId,
        });
        const runtimes = asJsonArray(runtimeList);
        const runtimeById: Record<string, Record<string, unknown>> = {};
        for (const rt of runtimes) {
          if (rt && typeof rt === "object" && "id" in rt) {
            runtimeById[String((rt as { id: string }).id)] = rt as Record<string, unknown>;
          }
        }

        const { data: bindList } = await serviceSb.rpc("ops_job_runtime_binds", {
          p_owner_user_id: userId,
        });
        const binds = asJsonArray(bindList);
        const bindByName: Record<string, {
          primary_runtime_id: string | null;
          runtime_name: string | null;
          runtime_type: string | null;
          runtime_enabled: boolean | null;
        }> = {};
        for (const j of binds) {
          if (!j || typeof j !== "object") continue;
          const row = j as {
            name?: string;
            primary_runtime_id?: string | null;
            runtime_name?: string | null;
            runtime_type?: string | null;
            runtime_enabled?: boolean | null;
          };
          const name = String(row.name ?? "");
          if (!name) continue;
          bindByName[name] = {
            primary_runtime_id: row.primary_runtime_id ? String(row.primary_runtime_id) : null,
            runtime_name: row.runtime_name ?? null,
            runtime_type: row.runtime_type ?? null,
            runtime_enabled: row.runtime_enabled ?? null,
          };
        }

        const queue = (payload.queue ?? {}) as Record<string, unknown>;
        const scheduled = Array.isArray(queue.scheduled) ? queue.scheduled : [];
        queue.scheduled = scheduled.map((row) => {
          const r = row as Record<string, unknown>;
          const name = String(r.name ?? "");
          const bind = bindByName[name];
          const rid = bind?.primary_runtime_id ?? null;
          const rt = rid ? runtimeById[rid] : null;
          const runtimeName = bind?.runtime_name ?? (rt ? rt.name ?? null : null);
          const runtimeType = bind?.runtime_type ?? (rt ? rt.runtime ?? null : null);
          const runtimeEnabled = bind?.runtime_enabled ??
            (rt ? Boolean(rt.enabled) : null);
          const unbound = !rid || runtimeEnabled === false;
          return {
            ...r,
            primary_runtime_id: rid,
            runtime_name: runtimeName,
            runtime_type: runtimeType,
            runtime_enabled: runtimeEnabled,
            unbound,
          };
        });
        queue.runtimes = runtimes;
        queue.unbound_count = (queue.scheduled as Array<{ unbound?: boolean }>).filter(
          (s) => s.unbound,
        ).length;

        const { data: hbRuns } = await serviceSb.rpc("ops_heartbeat_runs_recent", {
          p_limit: 10,
          p_owner_user_id: userId,
        });
        queue.recent_ticks = Array.isArray(hbRuns) ? hbRuns : [];
        payload.queue = queue;
      } catch (enrichErr) {
        console.warn(JSON.stringify({
          evt: "cockpit_queue_enrich_skip",
          error: enrichErr instanceof Error ? enrichErr.message : String(enrichErr),
        }));
      }

      return json(payload);
    }

    if (action === "job_set_runtime") {
      const jobName = String(body.job_name || "").trim();
      if (!jobName) return json({ error: "job_name required" }, 400);
      const runtimeId = body.runtime_id != null && String(body.runtime_id).trim()
        ? String(body.runtime_id).trim()
        : null;
      // Use user JWT so SECURITY DEFINER RPCs see auth.uid().
      const { error } = await userSb.rpc("ops_routine_set_runtime", {
        p_routine_name: jobName,
        p_runtime_id: runtimeId,
      });
      if (error) throw error;
      return json({ ok: true, job_name: jobName, primary_runtime_id: runtimeId });
    }

    if (action === "heartbeat_bootstrap") {
      const { data, error } = await userSb.rpc("ops_heartbeat_bootstrap");
      if (error) throw error;
      return json(data ?? { ok: true });
    }

    if (action === "heartbeat_run_now") {
      // Forward user JWT — ops-heartbeat run_now requires admin auth.uid().
      const res = await fetch(`${SUPABASE_URL}/functions/v1/ops-heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userToken}`,
          apikey: ANON_KEY,
        },
        body: JSON.stringify({
          action: "run_now",
          owner_user_id: userId,
        }),
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text.slice(0, 500) };
      }
      if (!res.ok) {
        return json({ ok: false, http_status: res.status, result: parsed }, 502);
      }
      return json({ ok: true, result: parsed });
    }

    if (action === "feedback_create") {
      const {
        item_type,
        item_id,
        verdict,
        note,
        title,
        source_path,
        wiki_source_path,
        approval_id,
        kind,
      } = body;
      if (!item_type || !item_id || !verdict) {
        return json({ error: "item_type, item_id, and verdict are required" }, 400);
      }

      const kindNorm = String(kind || "verdict").toLowerCase();
      if (!["verdict", "guidance"].includes(kindNorm)) {
        return json({ error: "kind must be verdict or guidance" }, 400);
      }

      const verdictNorm = String(verdict).toLowerCase();
      const allowedVerdicts = kindNorm === "guidance"
        ? ["noted", "approved", "rejected", "deferred"]
        : ["approved", "rejected", "deferred"];
      if (!allowedVerdicts.includes(verdictNorm)) {
        return json({
          error: kindNorm === "guidance"
            ? "guidance verdict must be noted (or approved/rejected/deferred)"
            : "verdict must be approved, rejected, or deferred",
        }, 400);
      }

      if (kindNorm === "guidance") {
        const noteTrim = note != null ? String(note).trim() : "";
        if (!noteTrim) return json({ error: "guidance requires a note" }, 400);
      }

      // W3-C (2026-07-29): the cockpit_feedback table write is REMOVED. The
      // `approvals` table is the verdict source of truth ((internal spec) "Cockpit —
      // Control Plane"; cockpit_feedback deprecated 2026-07-23, drops at
      // cutover per schema plan A5). A verdict now resolves the approvals row
      // directly; guidance lands on the comments spine (comment_create RPC).
      // Wire shape (action/params + {ok:true, id, status, created_at, ...})
      // is kept compatible with the existing cockpit-pages caller, which only
      // checks ok/error.

      if (kindNorm === "guidance") {
        const related = [{ type: String(item_type), id: String(item_id) }];
        const { data: comment, error: cErr } = await serviceSb.rpc("comment_create", {
          p_body: String(note),
          p_domain: "shared",
          p_author_user_id: userId,
          p_owner_user_id: userId,
          p_related: related,
        });
        if (cErr) throw cErr;
        const row = (comment ?? {}) as Record<string, unknown>;

        console.log(JSON.stringify({
          evt: "cockpit_guidance_comment_created",
          id: row.id ?? null,
          user_id: userId,
          item_type,
          item_id,
        }));

        return json({
          ok: true,
          id: row.id ?? null,
          status: "pending", // legacy wire vocab; comments-side status is 'unread'
          created_at: row.created_at ?? new Date().toISOString(),
          source_path: source_path != null ? String(source_path) : null,
          wiki_source_path: wiki_source_path != null ? String(wiki_source_path) : null,
          verdict: "noted",
          kind: "guidance",
          item_type: String(item_type),
          item_id: String(item_id),
          note: note != null ? String(note) : null,
          title: title != null ? String(title) : null,
        });
      }

      // Verdict path — resolve the approvals row itself (the SoT).
      let targetApprovalId = approval_id != null && String(approval_id).trim()
        ? String(approval_id).trim()
        : null;

      if (targetApprovalId) {
        const { data: approvals, error: apprErr } = await serviceSb
          .from("approvals")
          .select("id, owner_user_id, status")
          .eq("id", targetApprovalId)
          .limit(1);
        if (apprErr) throw apprErr;
        if (!approvals?.length) return json({ error: "approval_not_found" }, 404);
        const appr = approvals[0];
        if (appr.owner_user_id && appr.owner_user_id !== userId) {
          return json({ error: "forbidden" }, 403);
        }
      } else {
        // Legacy callers could omit approval_id (the old row was later applied
        // by the retired cockpit_feedback heartbeat job). Best-effort: resolve
        // the newest pending approval for this (item_type, item_id).
        const { data: matches, error: findErr } = await serviceSb
          .from("approvals")
          .select("id")
          .eq("item_type", String(item_type))
          .eq("item_id", String(item_id))
          .eq("status", "pending")
          .order("created_at", { ascending: false })
          .limit(1);
        if (findErr) throw findErr;
        if (!matches?.length) return json({ error: "approval_not_found" }, 404);
        targetApprovalId = String(matches[0].id);
      }

      const decidedAt = new Date().toISOString();
      const { data: updated, error: updErr } = await serviceSb
        .from("approvals")
        .update({
          status: verdictNorm, // approved | rejected | deferred
          decided_at: decidedAt,
          decision_notes: note != null && String(note).trim()
            ? String(note).trim()
            : `cockpit:${verdictNorm}`,
          updated_at: decidedAt,
        })
        .eq("id", targetApprovalId)
        .eq("status", "pending")
        .select("id, status, decided_at, decision_notes, item_type, item_id, title, wiki_source_path")
        .maybeSingle();
      if (updErr) throw updErr;
      if (!updated) {
        // Already decided elsewhere (another device / bulk resolve) — the
        // terminal-reopen DB trigger makes re-resolution a no-op anyway.
        return json({ error: "approval_not_pending" }, 409);
      }

      console.log(JSON.stringify({
        evt: "cockpit_approval_resolved",
        id: updated.id,
        user_id: userId,
        kind: kindNorm,
        verdict: verdictNorm,
        approval_id: targetApprovalId,
      }));

      return json({
        ok: true,
        id: updated.id,
        status: updated.status,
        created_at: updated.decided_at,
        wiki_source_path: updated.wiki_source_path ?? null,
        verdict: verdictNorm,
        kind: "verdict",
        item_type: updated.item_type ?? String(item_type),
        item_id: updated.item_id ?? String(item_id),
        note: note != null ? String(note) : null,
        title: updated.title ?? (title != null ? String(title) : null),
      });
    }

    if (action === "notification_resolve") {
      const { id, status } = body;
      if (!id || !status) {
        return json({ error: "id and status are required" }, 400);
      }

      const statusNorm = String(status).toLowerCase();
      if (!["read", "dismissed"].includes(statusNorm)) {
        return json({ error: "status must be read or dismissed" }, 400);
      }

      const { data, error } = await serviceSb.rpc("cockpit_notification_set_status", {
        p_id: String(id),
        p_status: statusNorm,
        p_owner_user_id: userId,
      });
      if (error) throw error;

      console.log(JSON.stringify({
        evt: "cockpit_notification_resolved",
        id,
        status: statusNorm,
        user_id: userId,
      }));

      return json(data as Record<string, unknown>);
    }

    if (action === "entity_get") {
      const table = String(body.record_table || "").toLowerCase();
      const recordId = String(body.record_id || body.id || "").trim();
      const allowed: Record<string, { select: string; nameCol: string }> = {
        contact: {
          select: "id,full_name,email,title,account_id,summary,lifecycle_stage,updated_at,created_at,extraction_metadata",
          nameCol: "full_name",
        },
        contacts: {
          select: "id,full_name,email,title,account_id,summary,lifecycle_stage,updated_at,created_at,extraction_metadata",
          nameCol: "full_name",
        },
        account: {
          select: "id,name,domain,website,industry,summary,updated_at,created_at,extraction_metadata",
          nameCol: "name",
        },
        accounts: {
          select: "id,name,domain,website,industry,summary,updated_at,created_at,extraction_metadata",
          nameCol: "name",
        },
        deal: {
          select: "id,name,stage,status,amount_cents,value,account_id,close_date,updated_at,created_at,agent_state",
          nameCol: "name",
        },
        deals: {
          select: "id,name,stage,status,amount_cents,value,account_id,close_date,updated_at,created_at,agent_state",
          nameCol: "name",
        },
        project: {
          select: "id,name,status,classification,account_id,client_account_id,repo_url,updated_at,created_at,agent_state",
          nameCol: "name",
        },
        projects: {
          select: "id,name,status,classification,account_id,client_account_id,repo_url,updated_at,created_at,agent_state",
          nameCol: "name",
        },
        campaign: {
          select: "id,name,status,campaign_type,goal,start_date,end_date,updated_at,created_at,metadata",
          nameCol: "name",
        },
        campaigns: {
          select: "id,name,status,campaign_type,goal,start_date,end_date,updated_at,created_at,metadata",
          nameCol: "name",
        },
      };
      const cfg = allowed[table];
      if (!cfg || !recordId) {
        return json({ error: "record_table and record_id required" }, 400);
      }
      const tableMap: Record<string, string> = {
        contact: "contacts",
        contacts: "contacts",
        account: "accounts",
        accounts: "accounts",
        deal: "deals",
        deals: "deals",
        project: "projects",
        projects: "projects",
        campaign: "campaigns",
        campaigns: "campaigns",
      };
      const realTable = tableMap[table];
      if (!realTable) return json({ error: "unsupported_table" }, 400);
      const { data, error } = await serviceSb
        .from(realTable)
        .select(cfg.select)
        .eq("id", recordId)
        .eq("owner_user_id", userId)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: "not_found" }, 404);
      const row = data as Record<string, unknown>;
      let wikiPath = "";
      const em = row.extraction_metadata as Record<string, unknown> | undefined;
      const as = row.agent_state as Record<string, unknown> | undefined;
      const md = row.metadata as Record<string, unknown> | undefined;
      const wikiSync =
        (em?.wiki_sync as Record<string, unknown> | undefined) ||
        (as?.wiki_sync as Record<string, unknown> | undefined) ||
        (md?.wiki_sync as Record<string, unknown> | undefined);
      if (wikiSync && typeof wikiSync.source_path === "string") {
        wikiPath = wikiSync.source_path;
      }
      return json({
        record_table: realTable,
        record_id: recordId,
        name: row[cfg.nameCol] ?? null,
        wiki_path: wikiPath || null,
        record: row,
      });
    }

    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "cockpit_api_error", error: msg }));
    return json({ error: msg }, 500);
  }
});
