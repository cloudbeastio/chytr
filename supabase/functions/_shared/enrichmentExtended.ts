// Extended enrichment: web_enrich (Exa), sentiment (Grok), scorecard + approvals.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { grokChatJson } from "./grokClient.ts";
import { decideAccountWebEnrich, GEO_INVENTORY_QUERY_SUFFIX } from "./webEnrichGuard.ts";
import { getIntegrationSecretSvc } from "./integrationSecret.ts";

const EXA_TIMEOUT_MS = 45_000;
const PROV_EXA_WEB = "exa-web";
// E.6 cost cap
const EXA_DAILY_CAP = 200;
const EXA_SETTINGS_KEY = "exa_daily_calls";

// In-process counter (resets per Edge fn invocation; authoritative state in app_settings)
let _exaCallsThisInvocation = 0;

async function checkAndIncrementExaQuota(sb: SupabaseClient): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const { data } = await sb.from("app_settings").select("value").eq("key", EXA_SETTINGS_KEY).maybeSingle();
    const val = (data as { value?: { date?: string; count?: number } } | null)?.value ?? {};
    const storedDate = val.date ?? "";
    const storedCount = storedDate === today ? (val.count ?? 0) : 0;
    if (storedCount >= EXA_DAILY_CAP) {
      console.log(JSON.stringify({ evt: "exa_daily_cap_hit", count: storedCount, cap: EXA_DAILY_CAP }));
      return false;
    }
    await sb.from("app_settings").upsert(
      { key: EXA_SETTINGS_KEY, value: { date: today, count: storedCount + 1 }, updated_at: new Date().toISOString() },
      { onConflict: "key" },
    );
    _exaCallsThisInvocation++;
    return true;
  } catch (e) {
    console.error(JSON.stringify({ evt: "exa_quota_check_err", error: String(e) }));
    return true; // fail open; don't block enrich on quota error
  }
}

export type WebEnrichJob = {
  kind: "web_enrich";
  msg_id?: number;
  read_ct?: number;
  owner_user_id?: string | null;
  contact_id?: string | null;
  account_id?: string | null;
  signal?: string | null;
};

export type SentimentJob = {
  kind: "sentiment";
  msg_id?: number;
  read_ct?: number;
  owner_user_id?: string | null;
  contact_id?: string | null;
  account_id?: string | null;
  activity_id?: string | null;
  signal?: string | null;
};

export type ScorecardJob = {
  kind: "scorecard";
  msg_id?: number;
  read_ct?: number;
  owner_user_id?: string | null;
  record_table: "contacts" | "accounts";
  record_id: string;
  campaign_id?: string | null;
  signal?: string | null;
  /** User feedback from approval UI; injected into Grok prompt for re-runs. */
  feedback?: string | null;
};

function log(evt: string, rest: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ evt, ...rest }));
}

function provRankExa(src?: string | null): number {
  if (src === "user") return 4;
  if (src === "extracted-high") return 3;
  if (src === PROV_EXA_WEB) return 2.75;
  if (src === "extracted-low") return 2;
  if (src === "imported") return 1;
  return 0;
}

async function exaSearch(query: string, category: string | null): Promise<string> {
  const key = await getIntegrationSecretSvc("exa", "api_key");
  if (!key) throw new Error("EXA_API_KEY not configured");
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), EXA_TIMEOUT_MS);
  try {
    const body: Record<string, unknown> = {
      query,
      numResults: 5,
      contents: { text: true },
      type: "neural",
    };
    if (category === "company" || category === "people") {
      body.category = category;
    }
    const res = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const tx = await res.text();
      throw new Error(`exa_http_${res.status}:${tx.slice(0, 400)}`);
    }
    const j = (await res.json()) as { results?: { text?: string; title?: string; url?: string }[] };
    const parts = (j.results ?? []).map((r) =>
      [r.title, r.url, r.text].filter(Boolean).join("\n")
    );
    return parts.join("\n---\n").slice(0, 12_000);
  } finally {
    clearTimeout(t);
  }
}

function addressHaystackForWebEnrich(aj: unknown): string {
  if (!aj || typeof aj !== "object") return "";
  const o = aj as Record<string, unknown>;
  const parts = [o.city, o.region, o.state, o.postal_code]
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean);
  return parts.join(" ");
}

async function isWebEnrichEligible(
  sb: SupabaseClient,
  owner: string,
  contactId: string | null | undefined,
  accountId: string | null | undefined,
): Promise<boolean> {
  if (contactId) {
    const { data: rows } = await sb
      .from("campaign_members")
      .select("id, campaigns!inner(status)")
      .eq("contact_id", contactId)
      .eq("campaigns.status", "active")
      .limit(1);
    if (rows && rows.length > 0) return true;

    const { data: evs } = await sb
      .from("email_contact_bridges")
      .select("activities!inner(id, type, occurred_at)")
      .eq("contact_id", contactId)
      .eq("activities.type", "calendar_event")
      .limit(20);
    const now = Date.now();
    const week = 7 * 24 * 3600 * 1000;
    for (const row of evs ?? []) {
      // deno-lint-ignore no-explicit-any
      const a = (row as any).activities as { occurred_at?: string } | undefined;
      const ts = a?.occurred_at ? new Date(a.occurred_at).getTime() : 0;
      if (ts >= now && ts <= now + week) return true;
    }
  }

  if (accountId) {
    const { data: rows } = await sb
      .from("campaign_members")
      .select("id, campaigns!inner(status)")
      .eq("account_id", accountId)
      .eq("campaigns.status", "active")
      .limit(1);
    if (rows && rows.length > 0) return true;
  }

  return false;
}

type CampaignGeoRow = {
  status?: string;
  metadata?: { sdr?: { mode?: string; geo_query?: string } };
};

function campaignFromMemberRow(row: unknown): CampaignGeoRow | null {
  if (!row || typeof row !== "object") return null;
  const camp = (row as { campaigns?: CampaignGeoRow | CampaignGeoRow[] }).campaigns;
  if (!camp) return null;
  return Array.isArray(camp) ? (camp[0] ?? null) : camp;
}

/** Active geo-inventory membership → Exa query must carry the campaign geo. */
async function loadAccountGeoQuerySuffix(sb: SupabaseClient, accountId: string): Promise<string> {
  try {
    const { data, error } = await sb
      .from("campaign_members")
      .select("campaigns!inner(status, metadata)")
      .eq("account_id", accountId)
      .limit(25);
    if (error) {
      log("web_enrich_geo_lookup_fail", { account_id: accountId, err: error.message });
      return "";
    }
    for (const row of data ?? []) {
      const camp = campaignFromMemberRow(row);
      const sdr = camp?.metadata?.sdr;
      if (camp?.status !== "active" || sdr?.mode !== "geo-inventory") continue;
      const custom = typeof sdr.geo_query === "string" ? sdr.geo_query.trim() : "";
      return custom || GEO_INVENTORY_QUERY_SUFFIX;
    }
    return "";
  } catch (e) {
    log("web_enrich_geo_lookup_fail", { account_id: accountId, err: String(e) });
    return "";
  }
}

export async function handleWebEnrich(sb: SupabaseClient, job: WebEnrichJob): Promise<void> {
  const owner = job.owner_user_id ?? null;
  if (!owner) {
    log("web_enrich_no_owner");
    return;
  }
  // bootstrap_top_n bypasses campaign/calendar eligibility — explicitly requested enrichment
  const bypassEligibility = job.signal === "bootstrap_top_n";
  if (!bypassEligibility) {
    const eligible = await isWebEnrichEligible(sb, owner, job.contact_id, job.account_id);
    if (!eligible) {
      log("web_enrich_skip_not_eligible", { contact_id: job.contact_id, account_id: job.account_id });
      return;
    }
  }

  let contact: Record<string, unknown> | null = null;
  let account: Record<string, unknown> | null = null;

  if (job.contact_id) {
    const { data } = await sb
      .from("contacts")
      .select(
        "id, full_name, first_name, last_name, email, title, linkedin_url, summary, address_json, field_provenance, account_id, owner_user_id, extraction_metadata",
      )
      .eq("id", job.contact_id)
      .maybeSingle();
    contact = data ?? null;
    if (contact?.account_id) {
      const { data: acc } = await sb
        .from("accounts")
        .select("id, name, domain, website, industry, summary, field_provenance, owner_user_id, extraction_metadata")
        .eq("id", String(contact.account_id))
        .maybeSingle();
      account = acc ?? null;
    }
  }
  if (!account && job.account_id) {
    const { data: acc } = await sb
      .from("accounts")
      .select("id, name, domain, website, industry, summary, field_provenance, owner_user_id, extraction_metadata")
      .eq("id", job.account_id)
      .maybeSingle();
    account = acc ?? null;
  }

  const exaSnippets: string[] = [];
  let accountSnippet = "";
  let geoQuerySuffix = "";
  if (account?.id) {
    geoQuerySuffix = await loadAccountGeoQuerySuffix(sb, String(account.id));
  }
  if (account) {
    const q = [String(account.name ?? ""), String(account.domain ?? ""), geoQuerySuffix]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (q.length > 2) {
      try {
        if (await checkAndIncrementExaQuota(sb)) {
          accountSnippet = await exaSearch(q, "company");
          exaSnippets.push(accountSnippet);
        }
      } catch (e) {
        log("web_enrich_exa_account_fail", { err: String(e) });
      }
    }
  }
  if (contact) {
    const cn = String(contact.full_name ?? "");
    const an = account ? String(account.name ?? "") : "";
    const ti = String(contact.title ?? "").trim();
    const loc = addressHaystackForWebEnrich(contact.address_json);
    const sumHint = String(contact.summary ?? "").trim().slice(0, 200);
    const q = [cn, an, ti, loc, sumHint].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    if (q.length > 2) {
      try {
        if (await checkAndIncrementExaQuota(sb)) {
          exaSnippets.push(await exaSearch(q, "people"));
        }
      } catch (e) {
        log("web_enrich_exa_contact_fail", { err: String(e) });
      }
    }
  }

  if (exaSnippets.length === 0) {
    log("web_enrich_no_snippets");
    return;
  }

  const sys =
    `You extract CRM field updates from web search snippets. The account name and domain in the query are the company we already have — do not assume the first search hit is that company. Return JSON only: { "confidence": 0-1, "contact": { "title", "linkedin_url", "summary" }, "account": { "industry", "website", "summary", "matched_domain", "hq_location", "page_title" } }. matched_domain is the registrable domain the snippets are actually about. hq_location is city and region. page_title is the page title of that same company. Omit keys or use null if the snippets disagree or you cannot tell. Never fill industry, website, or summary from a different company than matched_domain.`;
  const raw = await grokChatJson(sys, exaSnippets.join("\n\n"), { max_tokens: 1_200 });
  const parsed = JSON.parse(raw) as {
    confidence?: number;
    contact?: Record<string, string | null>;
    account?: Record<string, string | null>;
  };
  const conf = Math.min(1, Math.max(0, Number(parsed.confidence ?? 0.7)));
  const nowIso = new Date().toISOString();

  if (contact && contact.id) {
    const prov = (contact.field_provenance as Record<string, { source?: string; confidence?: number }>) ?? {};
    const patch: Record<string, unknown> = {};
    const nextProv = { ...prov };
    const inc = parsed.contact ?? {};
    for (const f of ["title", "linkedin_url", "summary"] as const) {
      const incoming = inc[f]?.trim();
      if (!incoming) continue;
      const existingProv = prov[f] ?? {};
      if (existingProv.source === "user") continue;
      if (provRankExa(PROV_EXA_WEB) < provRankExa(existingProv.source)) continue;
      patch[f] = incoming;
      nextProv[f] = { source: PROV_EXA_WEB, confidence: conf, at: nowIso, signal: job.signal ?? "web_enrich" } as {
        source?: string;
        confidence?: number;
        at?: string;
        signal?: string;
      };
    }
    if (Object.keys(patch).length > 0) {
      patch.field_provenance = nextProv;
      patch.last_enriched_at = nowIso;
      const meta = (contact.extraction_metadata as Record<string, unknown>) ?? {};
      patch.extraction_metadata = { ...meta, exa_web_at: nowIso };
      await sb.from("contacts").update(patch).eq("id", String(contact.id));
    }
  }

  if (account && account.id) {
    const prov = (account.field_provenance as Record<string, { source?: string; confidence?: number }>) ?? {};
    const patch: Record<string, unknown> = {};
    const nextProv = { ...prov };
    const inc = parsed.account ?? {};
    const decision = decideAccountWebEnrich({
      accountName: account.name != null ? String(account.name) : null,
      accountDomain: account.domain != null ? String(account.domain) : null,
      accountWebsite: account.website != null ? String(account.website) : null,
      websiteProvenance: prov.website?.source ?? null,
      extractedWebsite: inc.website != null ? String(inc.website) : null,
      matchedDomain: inc.matched_domain != null ? String(inc.matched_domain) : null,
      hqLocation: inc.hq_location != null ? String(inc.hq_location) : null,
      pageTitle: inc.page_title != null ? String(inc.page_title) : null,
      snippetText: accountSnippet,
      geoRequired: geoQuerySuffix.length > 0,
      nowIso,
    });
    if (!decision.accept) {
      log(decision.event ?? "web_enrich_domain_mismatch", {
        account_id: String(account.id),
        reason: decision.reason,
        website: decision.rejected?.website ?? null,
        matched_domain: decision.rejected?.matched_domain ?? null,
      });
      const meta = (account.extraction_metadata as Record<string, unknown>) ?? {};
      try {
        const { error } = await sb
          .from("accounts")
          .update({
            extraction_metadata: { ...meta, exa_web_at: nowIso, exa_web_rejected: decision.rejected },
            // T#######: a rejected lookup is an ATTEMPT, not an enrichment — never stamp the
            // success timestamp (it locks the account out of the 30d/90d due filters).
            last_enrich_attempt_at: nowIso,
            last_enrich_status: "failed",
            last_enrich_error: decision.reason ?? decision.event ?? "web_enrich_domain_mismatch",
          })
          .eq("id", String(account.id));
        if (error) {
          log("web_enrich_reject_write_fail", { account_id: String(account.id), err: error.message });
        }
      } catch (e) {
        log("web_enrich_reject_write_fail", { account_id: String(account.id), err: String(e) });
      }
    } else {
      for (const f of ["industry", "website", "summary"] as const) {
        const incoming = inc[f]?.trim();
        if (!incoming) continue;
        const existingProv = prov[f] ?? {};
        if (existingProv.source === "user") continue;
        if (provRankExa(PROV_EXA_WEB) < provRankExa(existingProv.source)) continue;
        patch[f] = incoming;
        nextProv[f] = { source: PROV_EXA_WEB, confidence: conf, at: nowIso, signal: job.signal ?? "web_enrich" } as {
          source?: string;
          confidence?: number;
          at?: string;
          signal?: string;
        };
      }
      if (Object.keys(patch).length > 0) {
        patch.field_provenance = nextProv;
        patch.last_enriched_at = nowIso;
        patch.last_enrich_attempt_at = nowIso;
        patch.last_enrich_status = "success";
        patch.last_enrich_error = null;
        const meta = (account.extraction_metadata as Record<string, unknown>) ?? {};
        patch.extraction_metadata = { ...meta, exa_web_at: nowIso };
        await sb.from("accounts").update(patch).eq("id", String(account.id));
      }
    }
  }

  const rid = String(job.contact_id ?? job.account_id ?? "");
  // Scorecard follow-up disabled (refactor brief Group F).
  /*
  if (rid) {
    await sb.rpc("enrichment_jobs_send", {
      p_message: {
        kind: "scorecard",
        record_table: job.contact_id ? "contacts" : "accounts",
        record_id: rid,
        owner_user_id: owner,
        signal: "post_web_enrich",
        priority: 4,
      },
    });
  }
  */

  log("web_enrich_done", { contact_id: job.contact_id, account_id: job.account_id });
}

export async function handleSentiment(sb: SupabaseClient, job: SentimentJob): Promise<void> {
  const cid = job.contact_id ?? null;
  if (!cid) {
    log("sentiment_no_contact");
    return;
  }
  const { data: c } = await sb
    .from("contacts")
    .select("id, owner_user_id, contact_kind, extraction_metadata")
    .eq("id", cid)
    .maybeSingle();
  if (!c || c.contact_kind === "automation") return;

  const { data: bridges } = await sb
    .from("email_contact_bridges")
    .select("email_activity_id")
    .eq("contact_id", cid)
    .limit(40);
  const actIds = [...new Set((bridges ?? []).map((b) => String(b.email_activity_id)))].filter(Boolean);
  let actRows: { type?: string; summary?: string; content?: string; occurred_at?: string }[] = [];
  if (actIds.length > 0) {
    const { data: ar } = await sb
      .from("activities")
      .select("type, summary, content, occurred_at")
      .in("id", actIds)
      .order("occurred_at", { ascending: false, nullsFirst: false })
      .limit(20);
    actRows = ar ?? [];
  }

  const lines: string[] = [];
  for (const a of actRows) {
    lines.push(
      `[${a.type}] ${a.occurred_at ?? ""}\n${String(a.summary ?? "").slice(0, 800)}\n${String(a.content ?? "").slice(0, 1200)}`,
    );
  }
  if (lines.length === 0) {
    log("sentiment_no_activities", { contact_id: cid });
    return;
  }

  const sys =
    `Analyze CRM communication tone and buying intent. Return JSON only:
{ "tone_score": 0-100, "trend": "improving"|"declining"|"stable", "buying_signals": string[], "relationship_notes": string, "intent_score": 0-100 }`;
  const raw = await grokChatJson(sys, lines.join("\n\n---\n\n"), { max_tokens: 1_200 });
  const parsed = JSON.parse(raw) as Record<string, unknown>;

  const meta = (c.extraction_metadata as Record<string, unknown>) ?? {};
  const nextMeta = {
    ...meta,
    sentiment_analysis: {
      ...parsed,
      computed_at: new Date().toISOString(),
      activity_id: job.activity_id ?? null,
    },
  };
  await sb.from("contacts").update({ extraction_metadata: nextMeta }).eq("id", cid);

  // Scorecard follow-up disabled (refactor brief Group F).
  /*
  await sb.rpc("enrichment_jobs_send", {
    p_message: {
      kind: "scorecard",
      record_table: "contacts",
      record_id: cid,
      owner_user_id: c.owner_user_id,
      signal: "post_sentiment",
      priority: 4,
    },
  });
  */

  log("sentiment_done", { contact_id: cid });
}

function clamp(n: number, lo = 0, hi = 100): number {
  return Math.max(lo, Math.min(hi, n));
}

/** String list from JSON criteria (icp_profiles.criteria). */
function icpStrList(crit: Record<string, unknown>, key: string): string[] {
  const v = crit[key];
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x).trim()).filter(Boolean);
}

/**
 * Scorecard fit from default icp_profiles.criteria.
 * Mirrors Chytr ICP markdown: industries, personas (title_keywords / roles),
 * messaging keywords, geography (regions), disqualifier_phrases.
 */
function computeIcpFit(
  crit: Record<string, unknown>,
  ctx: { industry?: string | null; title?: string | null; haystack: string },
): number {
  const industries = icpStrList(crit, "industries");
  const titleKws = [...icpStrList(crit, "title_keywords"), ...icpStrList(crit, "roles")];
  const keywords = icpStrList(crit, "keywords");
  const regions = icpStrList(crit, "regions");
  const disqual = icpStrList(crit, "disqualifier_phrases");
  const extended = titleKws.length > 0 || keywords.length > 0 || regions.length > 0 || disqual.length > 0;

  const ind = String(ctx.industry ?? "").toLowerCase();
  const title = String(ctx.title ?? "").toLowerCase();
  const stack = String(ctx.haystack ?? "").toLowerCase();

  if (industries.length > 0 && !extended) {
    if (!ind) return 55;
    return clamp(industries.some((i) => ind.includes(i.toLowerCase())) ? 85 : 35);
  }
  if (industries.length === 0 && !extended) return 55;

  const parts: number[] = [];
  if (industries.length > 0) {
    if (!ind) parts.push(55);
    else parts.push(industries.some((i) => ind.includes(i.toLowerCase())) ? 85 : 35);
  }
  if (titleKws.length > 0) {
    parts.push(titleKws.some((k) => title.includes(k.toLowerCase())) ? 82 : 38);
  }
  if (keywords.length > 0) {
    parts.push(keywords.some((k) => stack.includes(k.toLowerCase())) ? 78 : 36);
  }
  if (regions.length > 0) {
    parts.push(regions.some((r) => stack.includes(r.toLowerCase())) ? 80 : 37);
  }
  if (parts.length === 0) return 55;
  let score = Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
  if (disqual.length > 0 && disqual.some((p) => stack.includes(p.toLowerCase()))) {
    score = Math.min(score, 22);
  }
  return clamp(score);
}

async function loadWeights(
  sb: SupabaseClient,
  owner: string,
  campaignId: string | null | undefined,
): Promise<{ engagement: number; sentiment: number; fit: number; intent: number; relationship: number; completeness: number }> {
  const base = { engagement: 20, sentiment: 15, fit: 20, intent: 20, relationship: 15, completeness: 10 };
  const pick = (row: Record<string, unknown> | null) =>
    row
      ? {
          engagement: Number(row.engagement ?? base.engagement),
          sentiment: Number(row.sentiment ?? base.sentiment),
          fit: Number(row.fit ?? base.fit),
          intent: Number(row.intent ?? base.intent),
          relationship: Number(row.relationship ?? base.relationship),
          completeness: Number(row.completeness ?? base.completeness),
        }
      : base;
  if (campaignId) {
    const { data: cw } = await sb
      .from("scorecard_weights")
      .select("engagement, sentiment, fit, intent, relationship, completeness")
      .eq("owner_user_id", owner)
      .eq("campaign_id", campaignId)
      .maybeSingle();
    if (cw) return pick(cw as Record<string, unknown>);
  }
  const { data: def } = await sb
    .from("scorecard_weights")
    .select("engagement, sentiment, fit, intent, relationship, completeness")
    .eq("owner_user_id", owner)
    .is("campaign_id", null)
    .maybeSingle();
  return pick(def as Record<string, unknown> | null);
}

export async function handleScorecard(sb: SupabaseClient, job: ScorecardJob): Promise<void> {
  // Refactor brief Group F: off unless explicitly enabled (cb-scorecard-refresh replaces server path).
  if (Deno.env.get("CB_SCORECARD_ENABLED") !== "true") {
    log("scorecard_kind_disabled_group_f", { record_table: job.record_table, record_id: job.record_id });
    return;
  }

  const owner = job.owner_user_id ?? null;
  if (!owner || !job.record_id || !job.record_table) {
    log("scorecard_missing_fields");
    return;
  }

  const weights = await loadWeights(sb, owner, job.campaign_id ?? null);

  const { data: icpRow } = await sb
    .from("icp_profiles")
    .select("criteria")
    .eq("owner_user_id", owner)
    .eq("is_default", true)
    .maybeSingle();
  const icpCriteria = (icpRow?.criteria as Record<string, unknown>) ?? {};

  let completeness = 50;
  let engagement = 40;
  let sentiment = 50;
  let fit = 50;
  let intent = 40;
  let relationship = 50;
  let contactId: string | null = null;
  let accountId: string | null = null;

  if (job.record_table === "contacts") {
    contactId = job.record_id;
    const { data: c } = await sb
      .from("contacts")
      .select(
        "id, email, full_name, first_name, last_name, phone_primary, title, linkedin_url, summary, account_id, extraction_metadata, owner_user_id, team_id",
      )
      .eq("id", job.record_id)
      .maybeSingle();
    if (!c) return;
    accountId = (c.account_id as string | null) ?? null;

    const fields = [
      c.first_name,
      c.last_name,
      c.full_name,
      c.email,
      c.phone_primary,
      c.title,
      c.linkedin_url,
      c.summary,
    ];
    const filled = fields.filter((x) => x != null && String(x).trim() !== "").length;
    completeness = clamp((filled / 8) * 100 + (((c.extraction_metadata as Record<string, unknown>)?.exa_web_at) ? 10 : 0));

    const { count: bridgeCount } = await sb
      .from("email_contact_bridges")
      .select("id", { count: "exact", head: true })
      .eq("contact_id", job.record_id);
    const c30 = Number(bridgeCount ?? 0);
    engagement = clamp(Math.min(100, c30 * 8 + 10));

    const sa = ((c.extraction_metadata as Record<string, unknown>)?.sentiment_analysis) as Record<string, unknown> ?? {};
    sentiment = clamp(Number(sa.tone_score ?? 50));
    intent = clamp(Number(sa.intent_score ?? 40));

    const { data: bAll } = await sb
      .from("email_contact_bridges")
      .select("email_activity_id")
      .eq("contact_id", job.record_id);
    const allIds = [...new Set((bAll ?? []).map((b) => String(b.email_activity_id)))].filter(Boolean);
    let occ: string | undefined;
    if (allIds.length > 0) {
      const { data: la } = await sb
        .from("activities")
        .select("occurred_at")
        .in("id", allIds)
        .order("occurred_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      occ = la?.occurred_at as string | undefined;
    }
    const days = occ ? (Date.now() - new Date(occ).getTime()) / 86400000 : 90;
    relationship = clamp(100 - Math.min(days, 180) * 0.55);

    let acc: { industry?: string; name?: string; summary?: string; address_json?: unknown } | null = null;
    if (accountId) {
      const { data: accRow } = await sb
        .from("accounts")
        .select("industry, name, summary, address_json")
        .eq("id", accountId)
        .maybeSingle();
      acc = accRow;
    }
    const haystack = [
      c.full_name,
      c.title,
      c.summary,
      acc?.name,
      acc?.industry,
      acc?.summary,
      acc?.address_json != null ? JSON.stringify(acc.address_json) : "",
    ]
      .filter(Boolean)
      .join(" ");
    fit = computeIcpFit(icpCriteria, {
      industry: acc?.industry,
      title: (c.title as string | null | undefined),
      haystack,
    });

    const { data: members } = await sb
      .from("campaign_members")
      .select("id, member_status, campaign_id")
      .eq("contact_id", job.record_id);
    const actScore = Math.min(100, c30 * 10);
    for (const m of members ?? []) {
      let next = m.member_status as string;
      if (next === "targeted" && actScore >= 1) next = "contacted";
      else if (next === "contacted" && actScore >= 3) next = "engaged";
      else if (next === "engaged" && actScore >= 7) next = "qualified";
      if (next !== m.member_status) {
        await sb
          .from("campaign_members")
          .update({ member_status: next, status_changed_at: new Date().toISOString() })
          .eq("id", m.id as string);
      }
    }

    const lifecycleMap: Record<string, string> = {
      targeted: "lead",
      contacted: "lead",
      engaged: "mql",
      qualified: "sql",
      booked: "sql",
      converted: "customer",
      disqualified: "other",
    };
    const { data: statuses } = await sb
      .from("campaign_members")
      .select("member_status")
      .eq("contact_id", job.record_id);
    if (statuses && statuses.length > 0) {
      const order = ["targeted", "contacted", "engaged", "qualified", "booked", "converted"];
      let bestIdx = -1;
      let bestStatus = "targeted";
      for (const s of statuses) {
        const st = String((s as { member_status?: string }).member_status ?? "targeted");
        const idx = order.indexOf(st);
        if (idx > bestIdx) {
          bestIdx = idx;
          bestStatus = st;
        }
      }
      const ls = lifecycleMap[bestStatus];
      if (ls) {
        await sb.from("contacts").update({ lifecycle_stage: ls }).eq("id", job.record_id);
      }
    }
  } else {
    const { data: a } = await sb
      .from("accounts")
      .select("id, name, domain, website, industry, summary, address_json, extraction_metadata, owner_user_id, team_id")
      .eq("id", job.record_id)
      .maybeSingle();
    if (!a) return;
    accountId = job.record_id;
    const fields = [a.name, a.domain, a.website, a.industry, a.summary];
    completeness = clamp((fields.filter((x) => x != null && String(x).trim() !== "").length / 5) * 100);
    engagement = 45;
    sentiment = 55;
    const accHaystack = [
      a.name,
      a.domain,
      a.website,
      a.industry,
      a.summary,
      a.address_json != null ? JSON.stringify(a.address_json) : "",
    ]
      .filter(Boolean)
      .join(" ");
    fit = computeIcpFit(icpCriteria, { industry: a.industry, title: null, haystack: accHaystack });
    intent = 45;
    relationship = 50;
  }

  const composite =
    (completeness * weights.completeness +
      engagement * weights.engagement +
      sentiment * weights.sentiment +
      fit * weights.fit +
      intent * weights.intent +
      relationship * weights.relationship) /
    (weights.completeness +
      weights.engagement +
      weights.sentiment +
      weights.fit +
      weights.intent +
      weights.relationship);

  const dim = {
    completeness,
    engagement,
    sentiment,
    fit,
    intent,
    relationship,
  };

  const feedbackClause = job.feedback?.trim()
    ? `\n\nUser feedback from prior review: "${job.feedback.trim()}". Incorporate this when generating insights and actions.`
    : "";
  const sys =
    `Given CRM score dimensions JSON, write insights (3-5 sentences) and recommended_actions array of {action, reason, priority 1-5, risk_level: low|medium|high}. Return JSON only: { "insights": string, "recommended_actions": [...] }${feedbackClause}`;
  const raw = await grokChatJson(sys, JSON.stringify(dim), { max_tokens: 900 });
  const parsed = JSON.parse(raw) as {
    insights?: string;
    recommended_actions?: { action: string; reason?: string; priority?: number; risk_level?: string }[];
  };

  const { data: verRows } = await sb
    .from("entity_scorecards")
    .select("version")
    .eq("record_table", job.record_table)
    .eq("record_id", job.record_id)
    .order("version", { ascending: false })
    .limit(1);
  const nextVer = (verRows?.[0]?.version as number | undefined ?? 0) + 1;

  let teamId: string | null = null;
  if (job.record_table === "contacts") {
    const { data: crow } = await sb.from("contacts").select("team_id").eq("id", job.record_id).maybeSingle();
    teamId = (crow?.team_id as string | null) ?? null;
  } else {
    const { data: arow } = await sb.from("accounts").select("team_id").eq("id", job.record_id).maybeSingle();
    teamId = (arow?.team_id as string | null) ?? null;
  }

  const { data: inserted, error: insErr } = await sb
    .from("entity_scorecards")
    .insert({
      record_table: job.record_table,
      record_id: job.record_id,
      engagement,
      sentiment,
      fit,
      intent,
      relationship,
      completeness,
      composite,
      dimension_details: dim,
      payload: {
        scorecard_kind: "legacy_contact_account_v1",
        dimensions: dim,
        insights: parsed.insights ?? "",
        recommended_actions: parsed.recommended_actions ?? [],
        composite,
        version: nextVer,
        legacy_columns: {
          engagement,
          sentiment,
          fit,
          intent,
          relationship,
          completeness,
        },
      },
      insights: parsed.insights ?? "",
      recommended_actions: parsed.recommended_actions ?? [],
      version: nextVer,
      owner_user_id: owner,
      team_id: teamId,
    })
    .select("id")
    .single();
  if (insErr) throw insErr;
  const scorecardId = inserted?.id as string;

  if (job.record_table === "contacts") {
    await sb
      .from("contacts")
      .update({
        composite_score: composite,
        score_computed_at: new Date().toISOString(),
      })
      .eq("id", job.record_id);
  } else {
    await sb
      .from("accounts")
      .update({
        composite_score: composite,
        score_computed_at: new Date().toISOString(),
      })
      .eq("id", job.record_id);
  }

  // Cancel any remaining pending approvals from prior scorecard versions for this record
  // to prevent accumulation of stale actions across re-runs.
  const { data: priorScorecards } = await sb
    .from("entity_scorecards")
    .select("id")
    .eq("record_table", job.record_table)
    .eq("record_id", job.record_id)
    .neq("id", scorecardId);
  const priorIds = (priorScorecards ?? []).map((s) => (s as { id: string }).id).filter(Boolean);
  if (priorIds.length > 0) {
    await sb
      .from("approvals")
      .update({
        status: "rejected",
        decision_notes: "superseded:new_scorecard_version",
        decided_at: new Date().toISOString(),
      })
      .in("item_id", priorIds)
      .eq("item_type", "scorecard_action")
      .eq("status", "pending");
  }

  const actions = parsed.recommended_actions ?? [];
  for (const act of actions.slice(0, 8)) {
    const risk = (act.risk_level ?? "medium").toLowerCase();
    const snapshot = {
      title: act.action,
      action: act.action,
      description: act.reason ?? "",
      reason: act.reason ?? "",
      priority: act.priority ?? 3,
      risk_level: risk,
      assignee_id: owner,
      metadata: {
        contact_id: contactId,
        account_id: accountId,
        record_table: job.record_table,
        record_id: job.record_id,
      },
    };
    await sb.from("approvals").insert({
      item_type: "scorecard_action",
      item_id: scorecardId,
      item_snapshot: snapshot,
      requested_by: "system:scorecard",
      assigned_to: owner,
      status: "pending",
    });
  }

  log("scorecard_done", {
    record_table: job.record_table,
    record_id: job.record_id,
    composite,
    version: nextVer,
  });
}
