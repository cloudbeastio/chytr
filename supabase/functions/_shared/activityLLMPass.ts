/**
 * C.3 — Layer 1.5: single Grok call per substantive activity.
 * Consolidates: quality refine + context + summary + typed extractions.
 * Output written to activities.extraction_result.activity_llm.
 */
import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { GROK_MODEL_FAST, grokChatJson } from "./grokClient.ts";
import { sha256Hex } from "./hash.ts";

const MAX_CHARS_FULL = 40_000;
const HEAD_CHARS = 30_000;
const TAIL_CHARS = 10_000;
const CHUNK_SWEEP_THRESHOLD = 120_000;

export type ActionType =
  | "link"
  | "enrich_fact"
  | "new_mention"
  | "new_record"
  | "action_item"
  | "quality_refine"
  | "deal_proposal";

export type ExtractionItem = {
  id: string;
  action_type: ActionType;
  confidence: number;
  evidence_excerpt?: string | null;
  payload: Record<string, unknown>;
};

export type ActivityLLMResult = {
  input_hash: string;
  model: string;
  generated_at: string;
  quality_class: "substantive" | "transactional" | "notification" | "digest" | "noise";
  quality_reason: string | null;
  domain_id: string | null;
  deal_proposal: { name: string; confidence: number } | null;
  project_proposal: { name: string; confidence: number } | null;
  summary: string;
  key_topics: string[];
  extractions: ExtractionItem[];
  requires_chunk_sweep: boolean;
};

type CustomDomainRow = { id: string; name: string; email_domain_patterns: string[] | null };

function truncateText(text: string): { truncated: string; requiresChunkSweep: boolean } {
  if (text.length <= MAX_CHARS_FULL) return { truncated: text, requiresChunkSweep: false };
  const requiresChunkSweep = text.length > CHUNK_SWEEP_THRESHOLD;
  const truncated = `${text.slice(0, HEAD_CHARS)}\n\n[…truncated ${text.length - HEAD_CHARS - TAIL_CHARS} chars…]\n\n${text.slice(-TAIL_CHARS)}`;
  return { truncated, requiresChunkSweep };
}

function buildSystem(customDomains: CustomDomainRow[]): string {
  const domainsJson = JSON.stringify(
    customDomains.map((d) => ({ id: d.id, name: d.name, patterns: d.email_domain_patterns ?? [] })),
  );
  return `You are a CRM signal extractor. Analyze the provided email/calendar activity and return a single JSON object — no prose outside JSON.

WORKSPACE DOMAINS (match sender/recipient email domains to pick domain_id):
${domainsJson}

OUTPUT SCHEMA:
{
  "quality_class": "substantive|transactional|notification|digest|noise",
  "quality_reason": "one sentence",
  "domain_id": "<uuid from workspace domains above, or null>",
  "deal_proposal": { "name": "...", "confidence": 0.0 } | null,
  "project_proposal": { "name": "...", "confidence": 0.0 } | null,
  "summary": "2-4 sentence narrative suitable for RAG indexing",
  "key_topics": ["topic1", "topic2"],
  "extractions": [
    {
      "id": "ext_<short_unique>",
      "action_type": "link|enrich_fact|new_mention|new_record|action_item|quality_refine|deal_proposal",
      "confidence": 0.0,
      "evidence_excerpt": "verbatim from text (max 200 chars)",
      "payload": { ... }
    }
  ],
  "requires_chunk_sweep": false
}

EXTRACTION RULES:
- "link": only for entities already in the known_set (id resolvable). payload: { "entity_id": "<uuid>", "match_basis": "email|domain|name+employer|alias" }
- "enrich_fact": new contact/account facts confirmed in text. payload: { "target_entity_id":"<uuid>","predicate":"title|phone_primary|industry|linkedin_url|location","value":"...","supersedes":"old value or null" }
- "new_mention": person or org mentioned in body text (not headers) with NO existing entity_id. payload: { "proposed_type":"contact|account","name":"...","aliases":[],"context_facts":{} }
- "new_record": clear new contact/account to add (email address present or strong domain evidence). payload: { "proposed_type":"contact|account","name":"...","email":"...","account_id":"<uuid or null>","initial_facts":{} }
- "action_item": explicit task or follow-up. payload: { "description":"...","target_entity_id":"<uuid or null>","due_hint":"ISO date or null" }
- "deal_proposal": email thread suggests a deal/opportunity. payload: { "name":"...","confidence":0.0 }
- Set requires_chunk_sweep=true only for very long transcripts (>10k words body).
- Do NOT hallucinate entity_ids — only use IDs explicitly provided in known_set.
- quality_class definition: substantive=meaningful discussion/negotiation/planning; transactional=receipts/confirmations/short exchanges; notification=automated notices; digest=newsletters/aggregated content; noise=spam/marketing.`;
}

function buildUser(
  summary: string,
  content: string | null,
  rawPayload: Record<string, unknown> | null,
  truncated: string,
): string {
  const headers: string[] = [];
  if (rawPayload?.from) headers.push(`From: ${rawPayload.from}`);
  if (rawPayload?.to) headers.push(`To: ${rawPayload.to}`);
  if (rawPayload?.subject) headers.push(`Subject: ${rawPayload.subject}`);
  const hdr = headers.length ? headers.join("\n") + "\n\n" : "";
  return JSON.stringify({
    subject_or_summary: summary?.slice(0, 500) ?? "",
    headers: hdr,
    body: truncated,
    char_count: (content ?? "").length,
  });
}

export async function runActivityLLMPass(
  sb: SupabaseClient,
  activity: {
    id: string;
    type: string;
    source: string | null;
    summary: string | null;
    content: string | null;
    raw_payload: Record<string, unknown> | null;
    owner_user_id: string;
    quality_class?: string | null;
  },
): Promise<ActivityLLMResult | null> {
  const text = [activity.summary ?? "", activity.content ?? ""].join("\n").trim();
  if (!text) return null;

  const { truncated, requiresChunkSweep } = truncateText(text);

  const inputBundle = JSON.stringify({
    id: activity.id,
    type: activity.type,
    source: activity.source,
    text: truncated,
  });
  const input_hash = await sha256Hex(inputBundle);

  const { data: existingRow } = await sb
    .from("activities")
    .select("extraction_result")
    .eq("id", activity.id)
    .maybeSingle();
  const existing = (existingRow as { extraction_result?: Record<string, unknown> | null } | null)?.extraction_result;
  if (existing?.activity_llm && (existing.activity_llm as Record<string, unknown>).input_hash === input_hash) {
    return existing.activity_llm as unknown as ActivityLLMResult;
  }

  const { data: domainRows } = await sb
    .from("custom_domains")
    .select("id, name, email_domain_patterns")
    .eq("owner_user_id", activity.owner_user_id);
  const customDomains: CustomDomainRow[] = (domainRows ?? []) as CustomDomainRow[];

  const system = buildSystem(customDomains);
  const user = buildUser(
    activity.summary ?? "",
    activity.content,
    activity.raw_payload,
    truncated,
  );

  let raw: string;
  try {
    raw = await grokChatJson(system, user, { max_tokens: 4_000, temperature: 0.1, model: GROK_MODEL_FAST });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "activityLLMPass_grok_err", activity_id: activity.id, error: m }));
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    console.error(JSON.stringify({ evt: "activityLLMPass_parse_err", activity_id: activity.id, raw: raw?.slice(0, 500) }));
    return null;
  }

  const validQuality = ["substantive", "transactional", "notification", "digest", "noise"];
  const qc = (validQuality.includes(String(parsed.quality_class)) ? parsed.quality_class : "substantive") as ActivityLLMResult["quality_class"];

  const dealProp = parsed.deal_proposal as { name?: string; confidence?: number } | null | undefined;
  const projProp = parsed.project_proposal as { name?: string; confidence?: number } | null | undefined;

  const result: ActivityLLMResult = {
    input_hash,
    model: GROK_MODEL_FAST,
    generated_at: new Date().toISOString(),
    quality_class: qc,
    quality_reason: typeof parsed.quality_reason === "string" ? parsed.quality_reason : null,
    domain_id: typeof parsed.domain_id === "string" && parsed.domain_id.length > 30 ? parsed.domain_id : null,
    deal_proposal: dealProp?.name
      ? { name: String(dealProp.name), confidence: Number(dealProp.confidence ?? 0.5) }
      : null,
    project_proposal: projProp?.name
      ? { name: String(projProp.name), confidence: Number(projProp.confidence ?? 0.5) }
      : null,
    summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 2_000) : (activity.summary ?? ""),
    key_topics: Array.isArray(parsed.key_topics) ? (parsed.key_topics as string[]).slice(0, 20) : [],
    extractions: Array.isArray(parsed.extractions)
      ? (parsed.extractions as ExtractionItem[]).slice(0, 50)
      : [],
    requires_chunk_sweep: Boolean(parsed.requires_chunk_sweep) || requiresChunkSweep,
  };

  return result;
}
