// Resend newsletter helpers (T#######, the operator 2026-12-16).
// Keys come from Cockpit Settings > Integrations ('resend' slots, vault) via integrationSecret.ts.
// Pure helpers (normalizeEmail, screenEmailLocal, verifySvixSignature) are dependency-free so
// they are unit-testable under plain Node (tests/newsletter-resend.test.mjs).

// The footer (sender name, postal address, website) comes from Settings > Organization,
// i.e. the public.workspaces row (T#######, the operator 2026-12-25). There is no built-in default: a send
// with no legal name or postal address is refused.
// RESEND_API_BASE_URL points every call at a stand-in Resend for a test on a local stack
// (scripts/oss/smoke/resend-stand-in.mjs). Unset in every deployed project.
const RESEND_API = ((globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get("RESEND_API_BASE_URL") ?? "")
  .trim().replace(/\/+$/, "") || "https://api.resend.com";

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  return email;
}

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org",
  "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com",
  "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mailnesia.com", "mintemail.com",
]);

const ROLE_LOCAL_PARTS = new Set([
  "info", "sales", "support", "admin", "contact", "hello", "office", "team", "marketing",
  "billing", "noreply", "no-reply", "postmaster", "abuse", "webmaster", "hr", "jobs",
]);

const COMMON_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmail.co": "gmail.com", "gnail.com": "gmail.com",
  "hotmial.com": "hotmail.com", "yaho.com": "yahoo.com", "outlok.com": "outlook.com",
};

export type ScreenResult =
  | { ok: true; flags: string[] }
  | { ok: false; reason: "typo" | "disposable" | "no_mx"; suggestion?: string };

/** Static checks (no network): typo domains, disposable domains, role inbox flag. */
export function screenEmailLocal(email: string): ScreenResult {
  const [local, domain] = email.split("@") as [string, string];
  const typo = COMMON_TYPOS[domain];
  if (typo) return { ok: false, reason: "typo", suggestion: `${local}@${typo}` };
  if (DISPOSABLE_DOMAINS.has(domain)) return { ok: false, reason: "disposable" };
  const flags: string[] = [];
  if (ROLE_LOCAL_PARTS.has(local)) flags.push("role_inbox");
  return { ok: true, flags };
}

/** Static checks + MX lookup. A DNS error that isn't "no such domain" only flags. */
export async function screenEmail(email: string): Promise<ScreenResult> {
  const local = screenEmailLocal(email);
  if (!local.ok) return local;
  const domain = email.split("@")[1]!;
  try {
    // deno-lint-ignore no-explicit-any
    const resolve = (globalThis as any).Deno?.resolveDns as
      | ((q: string, t: "MX") => Promise<unknown[]>)
      | undefined;
    if (!resolve) {
      local.flags.push("mx_unchecked");
      return local;
    }
    const mx = await Promise.race([
      resolve(domain, "MX"),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000)),
    ]);
    if (!mx.length) return { ok: false, reason: "no_mx" };
  } catch (err) {
    const name = (err as { name?: string }).name ?? "";
    if (name === "NotFound") return { ok: false, reason: "no_mx" };
    local.flags.push("mx_unchecked");
  }
  return local;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify a Resend (Svix) webhook. Signed content is `${svix-id}.${svix-timestamp}.${body}`,
 * HMAC-SHA256 keyed with the base64 secret after "whsec_". 5-minute timestamp tolerance.
 */
export async function verifySvixSignature(
  rawBody: string,
  headers: { get(name: string): string | null },
  secret: string,
  nowSec: number = Date.now() / 1000,
): Promise<boolean> {
  const id = headers.get("svix-id");
  const ts = headers.get("svix-timestamp");
  const sigHeader = headers.get("svix-signature");
  if (!id || !ts || !sigHeader || !secret) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 5 * 60) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    b64ToBytes(secret.replace(/^whsec_/, "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${rawBody}`)),
  );
  const expected = bytesToB64(mac);
  return sigHeader.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    return version === "v1" && !!sig && constantTimeEq(sig, expected);
  });
}

export type ResendConfig = {
  apiKey: string;
  from: string;
  replyTo: string | null;
};

export class ResendError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, what: string) {
    super(`resend ${what} failed: ${status} ${body.slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

export async function resendFetch(cfg: { apiKey: string }, path: string, init: RequestInit): Promise<Response> {
  return fetch(`${RESEND_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/**
 * Create (or RE-SUBSCRIBE) a Resend contact and add it to the segment. Returns contact id.
 * Only for someone who signed up themselves: it clears an earlier unsubscribe. People added by hand go
 * through newsletterListSync.ts (T#######).
 */
export async function upsertResendContact(
  cfg: { apiKey: string },
  email: string,
  segmentId: string | null,
): Promise<string | null> {
  const body: Record<string, unknown> = { email, unsubscribed: false };
  if (segmentId) body.segments = [{ id: segmentId }];
  const res = await resendFetch(cfg, "/contacts", { method: "POST", body: JSON.stringify(body) });
  if (res.ok) {
    const data = (await res.json()) as { id?: string };
    return data.id ?? null;
  }
  if (res.status === 409 || res.status === 422) {
    const upd = await resendFetch(cfg, `/contacts/${encodeURIComponent(email)}`, {
      method: "PATCH",
      body: JSON.stringify({ unsubscribed: false }),
    });
    if (!upd.ok) throw new ResendError(upd.status, await upd.text(), "contact update");
    if (segmentId) {
      const seg = await resendFetch(
        cfg,
        `/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segmentId)}`,
        { method: "POST" },
      );
      if (!seg.ok && seg.status !== 409) throw new ResendError(seg.status, await seg.text(), "segment add");
    }
    const data = (await upd.json().catch(() => ({}))) as { id?: string };
    return data.id ?? null;
  }
  throw new ResendError(res.status, await res.text(), "contact create");
}

/** Stop all future broadcasts to this contact (bounce / complaint). */
export async function suppressResendContact(cfg: { apiKey: string }, email: string): Promise<void> {
  const res = await resendFetch(cfg, `/contacts/${encodeURIComponent(email)}`, {
    method: "PATCH",
    body: JSON.stringify({ unsubscribed: true }),
  });
  if (!res.ok && res.status !== 404) throw new ResendError(res.status, await res.text(), "suppress");
}

export type NewsletterOrg = { name: string; address: string; site: string | null };

export function newsletterOrgFromWorkspace(row: Record<string, unknown> | null | undefined): NewsletterOrg {
  function s(v: unknown): string {
    if (typeof v === "string") {
      const t = v.trim();
      return t.length > 0 ? t : "";
    }
    return "";
  }

  const name = s(row?.legal_name) || s(row?.name);
  const line1 = s(row?.address_line1);
  const line2 = s(row?.address_line2);
  const city = s(row?.city);
  const region = s(row?.region);
  const postal = s(row?.postal_code);

  const missing: string[] = [];
  if (!name) missing.push("legal name");
  if (!line1) missing.push("address line 1");
  if (!city) missing.push("city");
  if (!region) missing.push("state/region");
  if (!postal) missing.push("postal code");

  if (missing.length > 0) {
    throw new Error(`newsletter_org_incomplete: Settings > Organization is missing ${missing.join(", ")}. A commercial email needs a postal address; nothing was sent.`);
  }

  const address = [line1, line2, `${city}, ${region} ${postal}`].filter(Boolean).join(", ");

  let site = s(row?.website);
  site = site.replace(/^https?:\/\//i, "");
  site = site.replace(/^www\./, "");
  const cutIdx = site.search(/[\/?#]/);
  if (cutIdx !== -1) site = site.slice(0, cutIdx);
  site = site.toLowerCase();
  const siteResult: string | null = site || null;

  return { name, address, site: siteResult };
}

export function footerAddress(org: NewsletterOrg): string {
  return `${org.name} · ${org.address}`;
}

export function subscribedLine(org: NewsletterOrg): string {
  // True for people who signed up and for people added by hand (T#######).
  return `You're getting this because you're on the ${org.name} newsletter list${org.site ? ` (${org.site})` : ""}.`;
}

export function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// deno-lint-ignore no-explicit-any
export async function loadNewsletterOrg(sb: any, workspaceId?: string | null): Promise<NewsletterOrg> {
  const cols = "name, legal_name, website, address_line1, address_line2, city, region, postal_code";
  let q = sb.from("workspaces").select(cols);
  if (workspaceId) {
    q = q.eq("id", workspaceId);
  } else {
    q = q.order("created_at", { ascending: true }).limit(1);
  }
  const { data, error } = await q.maybeSingle();
  if (error) {
    throw new Error(`workspace_lookup_failed: ${error.message}`);
  }
  return newsletterOrgFromWorkspace(data);
}

// Welcome email copy is operator config, not code (T#######): campaigns.metadata.resend.welcome
// = { subject, body (markdown), text (optional plain-text body) } on the newsletter campaign.
// With nothing set, a neutral default is sent. The module carries no offer, sign-off or site URL.
export type WelcomeCopy = { subject: string | null; body: string | null; text: string | null };

export function welcomeCopyFromCampaign(metadata: unknown): WelcomeCopy {
  function safeStr(v: unknown): string | null {
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
    return null;
  }

  const result: WelcomeCopy = { subject: null, body: null, text: null };

  if (metadata === null || metadata === undefined || typeof metadata !== "object") return result;

  const m = metadata as Record<string, unknown>;
  const resend = m.resend;
  if (resend === null || resend === undefined || typeof resend !== "object") return result;

  const r = resend as Record<string, unknown>;
  const welcome = r.welcome;
  if (welcome === null || welcome === undefined || typeof welcome !== "object") return result;

  const w = welcome as Record<string, unknown>;
  result.subject = safeStr(w.subject);
  result.body = safeStr(w.body);
  result.text = safeStr(w.text);

  return result;
}

export function welcomeEmail(org: NewsletterOrg, copy?: WelcomeCopy | null): { subject: string; text: string; html: string } {
  const c = copy ?? null;

  const subject = c?.subject ?? `You're subscribed to the ${org.name} newsletter`;

  const defaultBody = "You're subscribed. Thanks for signing up.\n\nYou'll get new issues by email as they are published.";
  // Only a plain-text body set: the HTML is built from it too, so the two parts never disagree.
  const bodyMd = c?.body ?? c?.text ?? defaultBody;

  const UNSUB = 'Didn\'t sign up, or changed your mind? Reply "unsubscribe" and you\'re off. Every issue also has a one-click unsubscribe link.';

  let bodyText: string;
  if (c?.text) {
    bodyText = c.text;
  } else {
    bodyText = bodyMd
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1: $2")
      .replace(/\*\*/g, "");
  }

  const text = [bodyText, "", "--", footerAddress(org), UNSUB].join("\n");

  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#111;max-width:540px">
${markdownToHtml(bodyMd)}
<hr style="border:none;border-top:1px solid #e5e5e5;margin:24px 0 12px">
<p style="color:#888;font-size:12px">${escHtml(footerAddress(org))}<br>${UNSUB}</p>
</div>`;

  return { subject, text, html };
}

export async function sendEmail(
  cfg: ResendConfig,
  msg: { to: string[]; subject: string; text: string; html: string },
  idempotencyKey?: string,
): Promise<string | null> {
  const payload: Record<string, unknown> = { from: cfg.from, ...msg };
  if (cfg.replyTo) payload.reply_to = cfg.replyTo;
  const res = await resendFetch(cfg, "/emails", {
    method: "POST",
    body: JSON.stringify(payload),
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
  });
  if (!res.ok) throw new ResendError(res.status, await res.text(), "send");
  const data = (await res.json().catch(() => ({}))) as { id?: string };
  return data.id ?? null;
}

/** Wrap an issue body (HTML) in the broadcast shell: organization footer + Resend unsubscribe link. */
export function broadcastHtml(bodyHtml: string, org: NewsletterOrg): string {
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#111;max-width:600px;margin:0 auto">
${bodyHtml}
<hr style="border:none;border-top:1px solid #e5e5e5;margin:32px 0 12px">
<p style="color:#888;font-size:12px">${escHtml(subscribedLine(org))}<br>${escHtml(footerAddress(org))}<br><a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#888">Unsubscribe</a></p>
</div>`;
}

export function broadcastText(bodyText: string, org: NewsletterOrg): string {
  return `${bodyText}\n\n--\n${subscribedLine(org)}\n${footerAddress(org)}\nUnsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}`;
}

/** Minimal markdown → HTML for issue bodies (headings, paragraphs, bold, links, lists). */
export function markdownToHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  const blocks = md.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  return blocks.map((b) => {
    const lines = b.split("\n");
    const h = /^(#{1,3})\s+(.*)$/.exec(lines[0]!);
    if (h && lines.length === 1) {
      const n = h[1]!.length + 1;
      return `<h${n}>${inline(h[2]!)}</h${n}>`;
    }
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>`;
    }
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  }).join("\n");
}

// ---- Cockpit-config loaders (service-role client) -------------------------------------
// deno-lint-ignore no-explicit-any
type Sb = any;

export type NewsletterSetup = {
  cfg: ResendConfig;
  campaignId: string;
  segmentId: string | null;
  testRecipient: string | null;
  /** Organization footer data (Settings > Organization). Loading it is what refuses a send with no postal address. */
  org: NewsletterOrg;
  /** Welcome email copy from the campaign (metadata.resend.welcome); all-null = the neutral default. */
  welcome: WelcomeCopy;
};

/** Reads every 'resend' slot from Cockpit (vault). Throws `resend_not_configured:<slot>`. */
export async function loadNewsletterSetup(
  sb: Sb,
  getSecret: (sb: Sb, integration: string, slot: string) => Promise<string | null>,
  campaignOverride?: string | null,
): Promise<NewsletterSetup> {
  const [apiKey, from, replyTo, defaultCampaign, testRecipient] = await Promise.all([
    getSecret(sb, "resend", "api_key"),
    getSecret(sb, "resend", "from_address"),
    getSecret(sb, "resend", "reply_to"),
    getSecret(sb, "resend", "default_newsletter_campaign_id"),
    getSecret(sb, "resend", "test_recipient"),
  ]);
  if (!apiKey) throw new Error("resend_not_configured:api_key");
  if (!from) throw new Error("resend_not_configured:from_address");
  const campaignId = campaignOverride || defaultCampaign;
  if (!campaignId) throw new Error("resend_not_configured:default_newsletter_campaign_id");
  const { data, error } = await sb.from("campaigns").select("id, metadata, workspace_id").eq("id", campaignId).maybeSingle();
  if (error) throw new Error(`campaign_lookup_failed: ${error.message}`);
  if (!data) throw new Error("newsletter_campaign_not_found");
  const segmentId = (data.metadata?.resend?.segment_id as string | undefined)?.trim() || null;
  const org = await loadNewsletterOrg(sb, (data.workspace_id as string | null | undefined) ?? null);
  return { cfg: { apiKey, from, replyTo: replyTo || null }, campaignId, segmentId, testRecipient: testRecipient || null, org, welcome: welcomeCopyFromCampaign(data.metadata) };
}

// ---- Issue body rendering (T#######, 2026-12-28) ---------------------------------------
// metadata.newsletter.body_format: 'markdown' (default, unchanged) | 'html'.
// HTML fragment → wrapped in broadcastHtml (org footer + unsubscribe link).
// Full HTML document → sent as-is, but only if it carries the Resend unsubscribe token.
// metadata.newsletter.text_body (optional) → the plain-text part.

export const RESEND_UNSUBSCRIBE_TOKEN = "{{{RESEND_UNSUBSCRIBE_URL}}}";

export class NewsletterBodyError extends Error {
  fatal = true;
  constructor(message: string) {
    super(message);
  }
}

export function isFullHtmlDocument(body: string): boolean {
  return /<!doctype\s+html|<html[\s>]/i.test(body);
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
  mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", middot: "·", copy: "©",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#") && k !== "#39") return String.fromCodePoint(parseInt(k.slice(1), 10));
    return ENTITIES[k] ?? m;
  });
}

/** Plain text from an HTML issue body: drops head/style/script/comments, keeps links, list markers and line breaks. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<img\b[^>]*\balt\s*=\s*"([^"]*)"[^>]*>/gi, (_m, alt: string) => (alt.trim() ? `[${alt.trim()}]` : ""))
    .replace(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, "").trim();
      if (!href || href.startsWith("#") || href === RESEND_UNSUBSCRIBE_TOKEN) return label;
      return label && decodeEntities(label) !== decodeEntities(href) ? `${label} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)>/gi, "\t")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote|section|header|footer)>/gi, "\n")
    .replace(/<(p|div|h[1-6]|tr|table|ul|ol|blockquote|section|header|footer)\b[^>]*>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n---\n")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s)
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

export type RenderedIssue = { html: string; text: string; format: "markdown" | "html" };

/**
 * Build the broadcast html + text parts for one newsletter issue.
 * Throws NewsletterBodyError (fatal) for an unknown body_format or a full HTML document
 * without the unsubscribe token — never sends a commercial email without one.
 */
export function renderNewsletterBody(
  body: string,
  newsletterMeta: Record<string, unknown> | null | undefined,
  org: NewsletterOrg,
): RenderedIssue {
  const meta = newsletterMeta ?? {};
  const rawFormat = meta.body_format;
  const format = rawFormat === undefined || rawFormat === null || rawFormat === "" ? "markdown" : rawFormat;
  if (format !== "markdown" && format !== "html") {
    throw new NewsletterBodyError(`unsupported_body_format: ${String(format)} (use 'markdown' or 'html')`);
  }
  const textBody = typeof meta.text_body === "string" && meta.text_body.trim() ? meta.text_body.trim() : null;
  const textFrom = (t: string) => (t.includes(RESEND_UNSUBSCRIBE_TOKEN) ? t : broadcastText(t, org));

  if (format === "markdown") {
    return {
      format,
      html: broadcastHtml(markdownToHtml(body), org),
      text: textBody ? textFrom(textBody) : broadcastText(body, org),
    };
  }

  if (isFullHtmlDocument(body)) {
    if (!body.includes(RESEND_UNSUBSCRIBE_TOKEN)) {
      throw new NewsletterBodyError(
        `html_document_missing_unsubscribe: a full HTML document must contain ${RESEND_UNSUBSCRIBE_TOKEN}; nothing was sent.`,
      );
    }
    return { format, html: body, text: textFrom(textBody ?? htmlToText(body)) };
  }

  return { format, html: broadcastHtml(body, org), text: textFrom(textBody ?? htmlToText(body)) };
}
