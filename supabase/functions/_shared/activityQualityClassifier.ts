import { GROK_MODEL_FAST, grokChatJson } from "./grokClient.ts";

/**
 * The locked vocabulary shared with the cb-activity-classifier skill
 * (`(internal agent config)`). `excluded` is set by the
 * system, never by this heuristic. Legacy rows may still carry `notification`
 * (emitted by this module before T#######); readers keep accepting it, but this
 * module no longer writes it.
 */
export type QualityClass = "substantive" | "transactional" | "digest" | "noise";

export type QualityResult = {
  /** NULL when rules-only path leaves activity for client-side cb-activity-classifier. */
  quality_class: QualityClass | null;
  confidence: number;
  method: "rule" | "llm";
};

/** Parse "Name <user@example.com>" or bare email. Returns lowercased email or null. */
export function parseFromAddressString(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const br = s.match(/<([^<>]+@[^<>]+)>/);
  if (br?.[1]) return br[1]!.trim().toLowerCase();
  const bare = s.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (bare?.[1]) return bare[1]!.trim().toLowerCase();
  return null;
}

function fromLocalPartAndDomain(from: string | null | undefined): { local: string; domain: string } {
  const e = from && from.includes("@")
    ? from.toLowerCase()
    : parseFromAddressString(from) ?? "";
  const at = e.lastIndexOf("@");
  if (at < 0) return { local: "", domain: "" };
  return { local: e.slice(0, at), domain: e.slice(at + 1) };
}

function wordCount(s: string | null | undefined): number {
  if (s == null) return 0;
  return String(s).trim().split(/\s+/).filter((w) => w.length > 0).length;
}

function hasSubstantiveSignals(content: string, summary: string): boolean {
  const c = (content ?? "").toLowerCase();
  const su = (summary ?? "").trim();

  if (/\$[\d,]+(?:\.\d+)?\b/.test(c) || /\b\d+[\d,]*\s*(?:usd|dollars?)\b/i.test(c)) {
    return true;
  }
  if (/\b(sow|proposal|contract|agreement|nda)\b/i.test(c)) {
    return true;
  }
  const re = su.match(/^\s*re:\s*(.+)$/i);
  if (re?.[1]) {
    const rest = re[1]!.trim();
    if (wordCount(rest) >= 3) return true;
  }
  return false;
}

const BILLING_LOCAL_PARTS = new Set([
  "billing",
  "receipts",
  "receipt",
  "invoice",
  "invoices",
  "invoicing",
  "payments",
  "payment",
  "orders",
  "order-update",
  "order-updates",
  "statements",
]);

/**
 * Automated vendor billing mail: a billing-role sender, or a subject that is a
 * receipt / invoice / payment confirmation. A human replying on a thread
 * ("Re: invoice for the March SOW") is not caught: `re:` subjects are skipped.
 */
export function isVendorBilling(fromEmail: string | null, summary: string): boolean {
  const { local } = fromLocalPartAndDomain(fromEmail);
  if (local && BILLING_LOCAL_PARTS.has(local)) return true;
  const su = (summary ?? "").trim();
  if (/^(re|fwd?):/i.test(su)) return false;
  return /^(your\s+)?(receipt|invoice|payment (receipt|confirmation|received)|order confirmation)\b/i.test(su) ||
    /\b(your|a) receipt from\b/i.test(su);
}

function getSyntheticFrom(
  raw_payload: Record<string, unknown> | null,
  summaryFallback: string,
): { fromHeader: string; fromEmail: string | null; domain: string } {
  const fromH =
    (typeof raw_payload?.from === "string" && raw_payload.from) ||
    (() => {
      const org = raw_payload?.organizer as { email?: string } | undefined;
      if (org?.email && typeof org.email === "string") return org.email;
      return summaryFallback;
    })();
  const fromEmail = parseFromAddressString(fromH) ?? (fromH.includes("@") ? fromH.toLowerCase().trim() : null);
  const { domain } = fromLocalPartAndDomain(fromEmail);
  return { fromHeader: fromH, fromEmail, domain };
}

async function qualityLlmFallback(activity: {
  type: string;
  source: string;
  summary: string;
  content: string | null;
}): Promise<QualityResult> {
  const user = JSON.stringify({
    type: activity.type,
    source: activity.source,
    summary: (activity.summary ?? "").slice(0, 2_000),
    content: (activity.content ?? "").slice(0, 8_000),
  });
  const system =
    "Classify the activity. Reply with JSON only: { \"quality_class\": \"substantive\"|\"transactional\", \"confidence\": number 0-1 }.";
  const raw = await grokChatJson(system, user, {
    max_tokens: 200,
    temperature: 0.1,
    model: GROK_MODEL_FAST,
  });
  let q: string | undefined;
  let conf = 0.7;
  try {
    const j = JSON.parse(raw) as { quality_class?: string; confidence?: number };
    q = j.quality_class;
    if (typeof j.confidence === "number" && !Number.isNaN(j.confidence)) conf = j.confidence;
  } catch {
    return { quality_class: "transactional", confidence: 0.75, method: "llm" };
  }
  if (q === "substantive" || q === "transactional") {
    return { quality_class: q, confidence: conf, method: "llm" };
  }
  return { quality_class: "transactional", confidence: conf, method: "llm" };
}

export async function classifyActivityQuality(
  activity: {
    type: string;
    source: string;
    summary: string;
    content: string | null;
    raw_payload: Record<string, unknown> | null;
  },
  options?: { useLlm?: boolean },
): Promise<QualityResult> {
  const { fromHeader, fromEmail, domain } = getSyntheticFrom(
    activity.raw_payload,
    activity.summary,
  );
  const summary = (activity.summary ?? "").trim();
  const content = activity.content ?? "";
  const wc = wordCount(content);
  const lowFrom = (fromHeader ?? "").toLowerCase();
  const lowFromEmail = (fromEmail ?? "").toLowerCase();

  if (activity.source === "system" || activity.type === "system_event") {
    return { quality_class: "noise", confidence: 0.98, method: "rule" };
  }
  if (content.length < 10) {
    return { quality_class: "noise", confidence: 0.95, method: "rule" };
  }

  const notifFromPrefix =
    lowFromEmail === "user@example.com" ||
    lowFrom.includes("user@example.com") ||
    /(^|[\s<,])noreply@/i.test(fromHeader) ||
    /(^|[\s<,])notifications@/i.test(fromHeader) ||
    /(^|[\s<,])no-reply@/i.test(fromHeader);
  const notifSummary =
    /^accepted:/i.test(summary) ||
    /^declined:/i.test(summary) ||
    /^tentative:/i.test(summary) ||
    /^updated invitation:/i.test(summary);
  if (notifFromPrefix || notifSummary) {
    // Skill vocabulary: "system notifications, no-reply senders, automated
    // alerts" are `noise` (T####### — was the off-spec `notification`).
    return { quality_class: "noise", confidence: 0.95, method: "rule" };
  }

  const lowDomain = (domain ?? "").toLowerCase();
  if (/\bdigest\b/i.test(summary) || /\bdigest\b/i.test(fromHeader)) {
    return { quality_class: "digest", confidence: 0.92, method: "rule" };
  }
  if (lowDomain.includes("salesforce.com") && (/\bcommunity\b/i.test(summary) || /\bchatter\b/i.test(summary))) {
    return { quality_class: "digest", confidence: 0.9, method: "rule" };
  }
  if (lowDomain.includes(".newsletter.") || /newsletter@/i.test(fromHeader) || /newsletter@/i.test(lowFromEmail)) {
    return { quality_class: "digest", confidence: 0.9, method: "rule" };
  }
  if (/mailer-daemon@/i.test(fromHeader) || (lowFromEmail.startsWith("mailer-daemon@"))) {
    return { quality_class: "digest", confidence: 0.9, method: "rule" };
  }

  // Skill vocabulary: "vendor billing" is `noise`. Receipts and invoices
  // carry dollar amounts, so this must run before the substantive-signal
  // rule, which treats any `$` amount as substantive (T#######).
  if (isVendorBilling(fromEmail, summary)) {
    return { quality_class: "noise", confidence: 0.9, method: "rule" };
  }

  const forceSub = hasSubstantiveSignals(content, activity.summary);
  if (forceSub) {
    return { quality_class: "substantive", confidence: 0.9, method: "rule" };
  }

  let ruleTransactional = false;
  if (activity.type === "calendar_event" && wc < 100) {
    ruleTransactional = true;
  } else if (wc < 150) {
    ruleTransactional = true;
  }

  if (!ruleTransactional) {
    return { quality_class: "substantive", confidence: 0.85, method: "rule" };
  }

  if (options?.useLlm) {
    return qualityLlmFallback(activity);
  }
  // Rules-only ambiguous band: client cb-activity-classifier assigns quality_class.
  return { quality_class: null, confidence: 0.5, method: "rule" };
}
