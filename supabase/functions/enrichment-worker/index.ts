// Enrichment worker — handles kinds: link, enrich, web_enrich, sentiment, scorecard.
// Dispatched off pgmq `enrichment_jobs`. See docs/mastery-flywheel.md.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  handleScorecard,
  handleSentiment,
  handleWebEnrich,
  type ScorecardJob,
  type SentimentJob,
  type WebEnrichJob,
} from "../_shared/enrichmentExtended.ts";
import { applyFieldWrite, PROV_SRC_ENRICHMENT } from "../_shared/provenanceWrite.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const WORKER_BATCH = Math.min(Number(Deno.env.get("ENRICHMENT_WORKER_BATCH") ?? "8"), 50);
const MAX_RETRIES  = 5;

type Kind = "link" | "enrich" | "web_enrich" | "sentiment" | "scorecard";

type JobBase = {
  msg_id?: number;
  read_ct?: number;
  enqueued_at?: string;
  kind: Kind;
  owner_user_id?: string | null;
  priority?: number;
};

type LinkJob   = JobBase & { kind: "link"; entity_id: string };
type EnrichJob = JobBase & {
  kind: "enrich";
  contact_id?: string | null;
  account_id?: string | null;
  entity_id?: string | null;
  /** Source activity when enrichment drives off `activities.extraction_result` (brief engine removed) */
  activity_id?: string | null;
  signal?: string | null;
};
type Job =
  | LinkJob
  | EnrichJob
  | WebEnrichJob
  | SentimentJob
  | ScorecardJob;

// Field-level write-back precedence lives in the DB now: every write routes
// through public.apply_field_write() (20260728233000) with the canonical src
// vocab (human > crm > agent > enrichment > import; equal rank = newer wins).
// The old TS-side PROV_RANK compare (user/extracted-high/extracted-low/
// imported) is retired — the chokepoint normalizes those legacy stamps when it
// compares, so pre-cutover rows still rank correctly. (DB-SoT handoff §B5.)

type BatchPayload = { messages?: Job[] };

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "enrichment-worker" } },
  });
}

function log(evt: string, rest: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ evt, ...rest }));
}
function failLog(evt: string, err: unknown, rest: Record<string, unknown> = {}) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

// --- helpers -----------------------------------------------------------------

function emailDomain(email: string | null | undefined): string | null {
  if (!email) return null;
  const m = String(email).toLowerCase().match(/@([^>\s]+)/);
  return m ? m[1] : null;
}

function nameOverlap(a: string, b: string): number {
  const wa = new Set(String(a).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  const wb = new Set(String(b).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.max(wa.size, wb.size);
}

// --- handler: link -----------------------------------------------------------
// Resolve entity → contact (email exact or name+domain) / account (domain).
// Writes search_entities.record_id + record_table (replaces contact/account_entity_map).

async function handleLink(sb: SupabaseClient, job: LinkJob): Promise<void> {
  const { entity_id } = job;
  if (!entity_id) throw new Error("entity_id required");

  const { data: ent, error: ee } = await sb
    .from("search_entities")
    .select("id, canonical_name, aliases, entity_type, owner_user_id, status, record_id, metadata")
    .eq("id", entity_id)
    .maybeSingle();
  if (ee) throw ee;
  if (!ent) { log("link_entity_missing", { entity_id }); return; }
  if (ent.entity_type === "campaign") { log("link_skip_campaign", { entity_id }); return; }
  if (ent.status === "promoted" && ent.record_id) { log("link_already_promoted", { entity_id }); return; }

  const owner = ent.owner_user_id as string | null;
  if (!owner) return;

  const labels: string[] = [
    String(ent.canonical_name ?? ""),
    ...(Array.isArray(ent.aliases) ? (ent.aliases as string[]) : []),
  ].filter(Boolean);

  const metaEmails: string[] = Array.isArray((ent.metadata as { emails?: unknown })?.emails)
    ? ((ent.metadata as { emails: string[] }).emails as string[])
    : [];
  const emails = Array.from(new Set(metaEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)));
  const domains = Array.from(new Set(emails.map(emailDomain).filter((d): d is string => Boolean(d))));

  let recordId: string | null = null;
  let recordTable: string | null = null;

  // Contact: email exact match
  if (emails.length > 0 && ent.entity_type !== "account") {
    const { data } = await sb
      .from("contacts")
      .select("id, full_name")
      .eq("owner_user_id", owner)
      .in("email", emails)
      .limit(1);
    if (data?.length) {
      recordId = String(data[0].id);
      recordTable = "contacts";
    }
  }

  // Contact: name + domain fallback
  if (!recordId && labels.length > 0 && domains.length > 0 && ent.entity_type !== "account") {
    const { data: candidates } = await sb
      .from("contacts")
      .select("id, full_name, email")
      .eq("owner_user_id", owner)
      .ilike("email", `%@%`)
      .limit(200);
    let best: { id: string; conf: number } | null = null;
    for (const c of candidates ?? []) {
      const dom = emailDomain(String(c.email ?? ""));
      if (!dom || !domains.includes(dom)) continue;
      const overlap = Math.max(...labels.map((l) => nameOverlap(l, String(c.full_name ?? ""))), 0);
      if (overlap >= 0.5) {
        const conf = Math.min(0.9, 0.6 + overlap * 0.3);
        if (!best || conf > best.conf) best = { id: String(c.id), conf };
      }
    }
    if (best) { recordId = best.id; recordTable = "contacts"; }
  }

  // Account: domain exact match (entity_type=account or no contact found)
  if (!recordId && domains.length > 0) {
    const { data } = await sb
      .from("accounts")
      .select("id")
      .eq("owner_user_id", owner)
      .in("domain", domains)
      .limit(1);
    if (data?.length) { recordId = String(data[0].id); recordTable = "accounts"; }
  }

  if (recordId && recordTable) {
    const { error: ue } = await sb
      .from("search_entities")
      .update({ record_id: recordId, record_table: recordTable, status: "promoted", updated_at: new Date().toISOString() })
      .eq("id", entity_id);
    if (ue) throw ue;
    log("link_done", { entity_id, record_id: recordId, record_table: recordTable });
  } else {
    log("link_no_match", { entity_id, labels: labels.slice(0, 3), domains: domains.slice(0, 3) });
  }
}

// --- handler: enrich ---------------------------------------------------------
// Drives off `activities.extraction_result` (Grok path from ingestionOrchestrator).
// Diffs against contacts/accounts using field_provenance precedence.

const CONTACT_FIELDS = [
  "first_name", "last_name", "phone_primary", "title", "linkedin_url", "summary",
] as const;
type ContactField = typeof CONTACT_FIELDS[number];

const ACCOUNT_FIELDS = [
  "name", "domain", "website", "industry", "summary",
] as const;
type AccountField = typeof ACCOUNT_FIELDS[number];

function normalize(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === "unknown" || s.toLowerCase() === "null") return null;
  return s;
}

type ExtractionActivityJson = {
  confidence?: number;
  summary?: string;
  topics?: string[];
  concepts?: string[];
  eager_facts?: Record<string, { title?: string; role?: string; company?: string }>;
  skipped?: boolean;
  reason?: string;
};

async function handleEnrich(sb: SupabaseClient, job: EnrichJob): Promise<void> {
  const contactId = job.contact_id ?? null;
  const accountId = job.account_id ?? null;
  const entityId = job.entity_id ?? null;
  const activityId = job.activity_id ?? null;

  if (!activityId) {
    log("enrich_no_activity", { job });
    return;
  }
  if (!contactId && !accountId) {
    log("enrich_no_target", { activity_id: activityId });
    return;
  }

  const { data: act, error: ae } = await sb
    .from("activities")
    .select("id, extraction_result")
    .eq("id", activityId)
    .maybeSingle();
  if (ae) throw ae;
  if (!act) {
    log("enrich_activity_missing", { activity_id: activityId });
    return;
  }

  const rawEx = act.extraction_result as ExtractionActivityJson | null;
  if (!rawEx || typeof rawEx !== "object" || rawEx.skipped) {
    log("enrich_no_extraction", { activity_id: activityId });
    return;
  }

  const confOverall = typeof rawEx.confidence === "number" && !Number.isNaN(rawEx.confidence)
    ? rawEx.confidence
    : 0.75;
  // No more extracted-high/-low tier split: the chokepoint's canonical vocab
  // collapses both to src 'enrichment' (its own legacy normalization does the
  // same); confidence is still recorded per write via p_confidence.

  const extracted: Record<string, unknown> = { ...rawEx as Record<string, unknown> };
  delete extracted.topics;
  delete extracted.concepts;
  delete extracted.mentions_unverified;
  (extracted as { confidence: number }).confidence = confOverall;

  const contactSummary = normalize(rawEx.summary);
  if (contactSummary) extracted.summary = contactSummary;
  if (accountId) {
    const accountSummary = normalize(rawEx.summary);
    if (accountSummary) extracted.account_summary_text = accountSummary;
  }

  if (contactId && rawEx.eager_facts && typeof rawEx.eager_facts === "object") {
    const { data: c } = await sb
      .from("contacts")
      .select("email")
      .eq("id", contactId)
      .maybeSingle();
    const em = c?.email != null ? String(c.email).toLowerCase() : null;
    if (em) {
      const fact = (rawEx.eager_facts as Record<string, unknown>)[em] as
        { title?: string; role?: string; company?: string } | undefined;
      if (fact?.title) extracted.title = fact.title;
    }
  }

  if (Object.keys(extracted).length === 0) {
    log("enrich_empty_extracted", { activity_id: activityId });
    return;
  }

  // ---- contact write-back (through the provenance chokepoint) ----
  const targetContactId = contactId;
  let contactUpdated = 0;
  if (targetContactId) {
    const { data: c } = await sb
      .from("contacts")
      .select("id, first_name, last_name, phone_primary, title, linkedin_url, summary, contact_kind, owner_user_id")
      .eq("id", targetContactId)
      .maybeSingle();
    if (c && c.contact_kind !== "automation") {
      for (const f of CONTACT_FIELDS) {
        const incoming = normalize((extracted as Record<string, unknown>)[f]);
        if (incoming === null) continue;
        // don't rewrite identical (avoids a no-op provenance re-stamp)
        const existingVal = (c as Record<string, unknown>)[f] as string | null;
        if (existingVal && existingVal.trim() === incoming) continue;
        // Precedence is the DB's call: apply_field_write compares canonical
        // ranks (a human/crm-stamped field returns applied=false
        // lower_precedence instead of being clobbered) and stamps
        // field_provenance + field_history atomically.
        const res = await applyFieldWrite(sb, {
          table: "contacts",
          id: String(targetContactId),
          field: f,
          value: incoming,
          src: PROV_SRC_ENRICHMENT,
          actor: `enrichment-worker:${activityId}`,
          confidence: confOverall,
        });
        if (res.applied) contactUpdated++;
        else if (res.reason === "rpc_error") {
          failLog("enrich_afw_err", res.error, { contact_id: targetContactId, field: f });
        }
      }
      if (contactUpdated > 0) {
        // bookkeeping stamp, not a provenance-governed business field
        await sb
          .from("contacts")
          .update({ last_enriched_at: new Date().toISOString() } as never)
          .eq("id", targetContactId);
      }
    }
  }

  // ---- account write-back (through the provenance chokepoint) ----
  const targetAccountId = accountId;
  let accountUpdated = 0;
  if (targetAccountId) {
    const { data: a } = await sb
      .from("accounts")
      .select("id, name, domain, website, industry, summary, owner_user_id")
      .eq("id", targetAccountId)
      .maybeSingle();
    if (a) {
      // Map extracted keys -> account columns
      const accountMap: Record<AccountField, string> = {
        name:     "account_name",
        domain:   "account_domain",
        website:  "account_website",
        industry: "account_industry",
        summary:  "account_summary_text",
      };
      for (const f of ACCOUNT_FIELDS) {
        const incoming = normalize((extracted as Record<string, unknown>)[accountMap[f]]);
        if (incoming === null) continue;
        const existingVal = (a as Record<string, unknown>)[f] as string | null;
        if (existingVal && existingVal.trim() === incoming) continue;
        const res = await applyFieldWrite(sb, {
          table: "accounts",
          id: String(targetAccountId),
          field: f,
          value: f === "domain" ? incoming.toLowerCase() : incoming,
          src: PROV_SRC_ENRICHMENT,
          actor: `enrichment-worker:${activityId}`,
          confidence: confOverall,
        });
        if (res.applied) accountUpdated++;
        else if (res.reason === "rpc_error") {
          failLog("enrich_afw_err", res.error, { account_id: targetAccountId, field: f });
        }
      }
      if (accountUpdated > 0) {
        await sb
          .from("accounts")
          .update({ last_enriched_at: new Date().toISOString() } as never)
          .eq("id", targetAccountId);
      }
    }
  }

  log("enrich_done", {
    activity_id: activityId,
    entity_id: entityId,
    signal: job.signal ?? "activity_extraction",
    contact_id: targetContactId,
    account_id: targetAccountId,
    contact_fields_updated: contactUpdated,
    account_fields_updated: accountUpdated,
    source: PROV_SRC_ENRICHMENT,
    confidence: confOverall,
  });
}

// --- dispatcher --------------------------------------------------------------

async function processOne(sb: SupabaseClient, job: Job): Promise<"ok" | "fail"> {
  const msgId = job.msg_id;
  if (msgId == null) return "fail";
  try {
    switch (job.kind) {
      case "link":
        await handleLink(sb, job);
        break;
      case "enrich":
        await handleEnrich(sb, job);
        break;
      case "web_enrich":
        await handleWebEnrich(sb, job);
        break;
      case "sentiment":
        await handleSentiment(sb, job);
        break;
      case "scorecard":
        await handleScorecard(sb, job);
        break;
      default: {
        const _x: never = job;
        throw new Error(`unknown_kind:${(_x as Job).kind}`);
      }
    }
  } catch (e) {
    throw e;
  }
  const { error: de } = await sb.rpc("enrichment_jobs_delete", { p_msg_id: Number(msgId) });
  if (de) throw de;
  return "ok";
}

// --- HTTP entry --------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  // verify_jwt=false at the gateway: authenticate here (service bearer or the
  // x-cron-secret util.invoke_edge_function sends). See _shared/cronAuth.ts.
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  try {
    const sb = svc();
    const raw: unknown = await req.json().catch(() => ({}));
    const jobs: Job[] = Array.isArray(raw)
      ? (raw as Job[])
      : (raw as BatchPayload | null)?.messages
      ? (raw as BatchPayload).messages!
      : (raw as Job) && typeof (raw as Job).kind === "string"
      ? [raw as Job]
      : [];

    if (jobs.length === 0) {
      return new Response(JSON.stringify({ ok: true, processed: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const batch = jobs.slice(0, WORKER_BATCH);
    let processed = 0;

    for (const j of batch) {
      const readCt = Number(j.read_ct ?? 0);
      const key = { msg_id: j.msg_id, kind: j.kind, read_ct: readCt };
      try {
        const r = await processOne(sb, j);
        if (r === "ok") processed++;
      } catch (err) {
        failLog("enrich_fail", err, { ...key });
        if (readCt >= MAX_RETRIES) {
          try {
            await sb.rpc("enrichment_jobs_dead_insert", {
              p_payload: JSON.parse(JSON.stringify(j)) as never,
              p_error: err instanceof Error ? err.message : String(err),
              p_read_ct: readCt,
              p_enqueued_at:
                j.enqueued_at != null && j.enqueued_at !== ""
                  ? new Date(String(j.enqueued_at)).toISOString()
                  : null,
            });
            if (j.msg_id != null) {
              await sb.rpc("enrichment_jobs_delete", { p_msg_id: Number(j.msg_id) });
            }
          } catch (e) {
            failLog("enrich_dlq_fail", e, { ...key });
          }
        }
      }
    }

    return new Response(JSON.stringify({ ok: true, processed }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    failLog("enrichment_worker_fatal", e, {});
    return new Response(JSON.stringify({ error: "worker_error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
