import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { GROK_MODEL_FAST, grokChatJson } from "./grokClient.ts";
import { extractDomain, FREE_EMAIL_DOMAINS } from "./domainUtils.ts";
import { parseFromAddressString } from "./activityQualityClassifier.ts";

// Auto-create disabled — proposals stored on activities for agent/human approval
// const AUTO_CREATE_MIN = 0.92;

export type ContextResult = {
  domain_id: string | null;
  deal_id: string | null;
  project_id: string | null;
  proposed_deal_name: string | null;
  proposed_project_name: string | null;
  confidence: number;
  method: "domain_pattern" | "llm";
};

type CustomDomainRow = { id: string; name: string; email_domain_patterns: string[] | null };
type NamedRow = { id: string; name: string };

type OwnerCache = {
  customDomains: CustomDomainRow[];
  deals: NamedRow[];
  projects: NamedRow[];
};

const ownerContextCache = new Map<string, OwnerCache>();

function failLog(evt: string, err: unknown, rest: Record<string, unknown> = {}) {
  const e = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ evt, error: e, ...rest }));
}

/** All emails from from/to, calendar organizer + attendees, deduped. */
export function collectEmailsFromRawPayload(raw_payload: Record<string, unknown> | null): string[] {
  if (!raw_payload) return [];
  const out: string[] = [];
  const add = (s: string | null | undefined) => {
    const e = s ? parseFromAddressString(s) ?? (s.includes("@") ? s.trim().toLowerCase() : null) : null;
    if (e) out.push(e);
  };
  if (typeof raw_payload.from === "string") add(raw_payload.from);
  if (typeof raw_payload.to === "string") {
    for (const part of raw_payload.to.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
      add(part);
    }
  }
  const org = raw_payload.organizer as { email?: string } | undefined;
  if (org?.email) add(org.email);
  const att = raw_payload.attendees as { email?: string }[] | undefined;
  if (Array.isArray(att)) {
    for (const a of att) if (a?.email) add(a.email);
  }
  return [...new Set(out)];
}

function patternMatchesEmailDomain(pattern: string, emailDomain: string): boolean {
  const p = (pattern ?? "").trim().toLowerCase();
  const d = (emailDomain ?? "").trim().toLowerCase();
  if (!p || !d) return false;
  return d === p || d.endsWith(`.${p}`);
}

function matchDomainIdFromCache(domains: CustomDomainRow[], emailDomains: Set<string>): string | null {
  for (const row of domains) {
    const patterns = row.email_domain_patterns ?? [];
    for (const pat of patterns) {
      for (const d of emailDomains) {
        if (patternMatchesEmailDomain(pat, d)) return row.id;
      }
    }
  }
  return null;
}

function haystackForMatch(summary: string, content: string | null): string {
  return `${(summary ?? "")}\n${(content ?? "")}`.toLowerCase();
}

function firstNameSubstring(
  items: NamedRow[],
  hay: string,
): { id: string; name: string } | null {
  const sorted = [...items].sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0));
  for (const it of sorted) {
    const n = (it.name ?? "").trim().toLowerCase();
    if (n.length >= 2 && hay.includes(n)) {
      return { id: it.id, name: it.name };
    }
  }
  return null;
}

async function loadOwnerCache(sb: SupabaseClient, owner_user_id: string): Promise<OwnerCache> {
  const hit = ownerContextCache.get(owner_user_id);
  if (hit) return hit;

  const { data: cd, error: cde } = await sb
    .from("custom_domains")
    .select("id, name, email_domain_patterns")
    .eq("owner_user_id", owner_user_id);
  if (cde) throw cde;

  const { data: dl, error: dle } = await sb
    .from("deals")
    .select("id, name")
    .eq("owner_user_id", owner_user_id)
    .eq("status", "open");
  if (dle) throw dle;

  const { data: pj, error: pje } = await sb
    .from("projects")
    .select("id, name")
    .eq("owner_user_id", owner_user_id)
    .eq("status", "active");
  if (pje) throw pje;

  const cache: OwnerCache = {
    customDomains: (cd ?? []) as CustomDomainRow[],
    deals: (dl ?? []) as NamedRow[],
    projects: (pj ?? []) as NamedRow[],
  };
  ownerContextCache.set(owner_user_id, cache);
  return cache;
}

type LlmContextPayload = {
  domain_id: string | null;
  deal_id: string | null;
  project_id: string | null;
  proposed_deal_name: string | null;
  proposed_project_name: string | null;
  confidence: number;
};

function parseLlmContext(raw: string): LlmContextPayload | null {
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    return {
      domain_id: typeof j.domain_id === "string" ? j.domain_id : null,
      deal_id: typeof j.deal_id === "string" ? j.deal_id : null,
      project_id: typeof j.project_id === "string" ? j.project_id : null,
      proposed_deal_name: typeof j.proposed_deal_name === "string" ? j.proposed_deal_name : null,
      proposed_project_name: typeof j.proposed_project_name === "string" ? j.proposed_project_name : null,
      confidence: typeof j.confidence === "number" && !Number.isNaN(j.confidence) ? j.confidence : 0.7,
    };
  } catch {
    return null;
  }
}

export async function classifyActivityContext(
  sb: SupabaseClient,
  activity: {
    id: string;
    type: string;
    source: string;
    summary: string;
    content: string | null;
    raw_payload: Record<string, unknown> | null;
    owner_user_id: string;
  },
  options?: { useLlm?: boolean },
): Promise<ContextResult> {
  const owner = activity.owner_user_id;
  const emails = collectEmailsFromRawPayload(activity.raw_payload);
  const emailDomains = new Set<string>();
  for (const e of emails) {
    const d = extractDomain(e);
    if (d) emailDomains.add(d);
  }
  const nonFreeDomains = [...emailDomains].filter((d) => !FREE_EMAIL_DOMAINS.has(d));

  const cache = await loadOwnerCache(sb, owner);
  const domainIdRule = matchDomainIdFromCache(cache.customDomains, emailDomains);
  const hay = haystackForMatch(activity.summary, activity.content);
  const dealMatch = firstNameSubstring(cache.deals, hay);
  const projMatch = firstNameSubstring(cache.projects, hay);

  let domain_id: string | null = domainIdRule;
  let deal_id: string | null = dealMatch?.id ?? null;
  let project_id: string | null = projMatch?.id ?? null;

  const hasDeterministic = !!(domainIdRule || dealMatch || projMatch);
  if (!options?.useLlm) {
    return {
      domain_id,
      deal_id,
      project_id,
      proposed_deal_name: null,
      proposed_project_name: null,
      confidence: hasDeterministic ? 0.9 : 0.4,
      method: "domain_pattern",
    };
  }

  const needLlm = !hasDeterministic || !domain_id || !deal_id || !project_id;
  if (!needLlm) {
    return {
      domain_id,
      deal_id,
      project_id,
      proposed_deal_name: null,
      proposed_project_name: null,
      confidence: 0.9,
      method: "domain_pattern",
    };
  }

  let proposed_deal_name: string | null = null;
  let proposed_project_name: string | null = null;
  let confidence = 0.7;
  let method: "domain_pattern" | "llm" = "llm";

  try {
    const domainList = cache.customDomains
      .map((d) => ({ id: d.id, name: d.name, patterns: d.email_domain_patterns ?? [] }));
    const user = JSON.stringify({
      activity: {
        id: activity.id,
        type: activity.type,
        source: activity.source,
        summary: (activity.summary ?? "").slice(0, 3_000),
        content: (activity.content ?? "").slice(0, 12_000),
        email_domains: [...emailDomains],
        non_free_email_domains: nonFreeDomains,
      },
      custom_domains: domainList,
      open_deals: cache.deals,
      active_projects: cache.projects,
      deterministic: { domain_id, deal_id, project_id },
    });
    const system =
      "Map this activity to CRM context. Return JSON only: { \"domain_id\": string|null, \"deal_id\": string|null, \"project_id\": string|null, \"proposed_deal_name\": string|null, \"proposed_project_name\": string|null, \"confidence\": number 0-1 }. Use only ids from the lists. Propose new names only when no deal/project matches.";
    const raw = await grokChatJson(system, user, {
      max_tokens: 800,
      temperature: 0.15,
      model: GROK_MODEL_FAST,
    });
    const llm = parseLlmContext(raw);
    if (llm) {
      if (!domain_id && llm.domain_id && cache.customDomains.some((c) => c.id === llm.domain_id)) {
        domain_id = llm.domain_id;
      }
      if (!deal_id && llm.deal_id && cache.deals.some((d) => d.id === llm.deal_id)) {
        deal_id = llm.deal_id;
      }
      if (!project_id && llm.project_id && cache.projects.some((p) => p.id === llm.project_id)) {
        project_id = llm.project_id;
      }
      if (!deal_id) proposed_deal_name = llm.proposed_deal_name;
      if (!project_id) proposed_project_name = llm.proposed_project_name;
      confidence = llm.confidence;
    }
  } catch (e) {
    failLog("context_llm_err", e, { activity_id: activity.id, owner });
    return {
      domain_id: domainIdRule,
      deal_id: dealMatch?.id ?? null,
      project_id: projMatch?.id ?? null,
      proposed_deal_name: null,
      proposed_project_name: null,
      confidence: hasDeterministic ? 0.75 : 0.35,
      method: hasDeterministic ? "domain_pattern" : "llm",
    };
  }

  return {
    domain_id,
    deal_id,
    project_id,
    proposed_deal_name,
    proposed_project_name,
    confidence,
    method,
  };
}
