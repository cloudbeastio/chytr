/**
 * Email sorting rules (public.inbound_email_rules) and the test-mode report
 * (public.inbound_route_comparison_v) — T#######.
 *
 * Writes go straight to the table with the signed-in user's JWT: RLS allows admins
 * only, and a database trigger stamps who changed what. There is no service-role
 * path here and no RPC. Nothing in this module can start or change email handling:
 * the sorter runs in test mode and only records.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const EMAIL_RULE_MATCH_KINDS = [
  "sender_email",
  "sender_domain",
  "sender_localpart",
  "subject_contains",
] as const;
export const EMAIL_RULE_OUTCOMES = ["reply", "task", "fyi", "nothing", "skip", "classify"] as const;

export type EmailRuleMatchKind = (typeof EMAIL_RULE_MATCH_KINDS)[number];
export type EmailRuleOutcome = (typeof EMAIL_RULE_OUTCOMES)[number];

export type EmailRule = {
  id: string;
  slug: string;
  match_kind: EmailRuleMatchKind;
  pattern: string;
  outcome: EmailRuleOutcome;
  priority: number;
  enabled: boolean;
  notes: string | null;
  updated_at: string;
  updated_by: string | null;
};

export type EmailRuleInput = {
  slug?: unknown;
  match_kind?: unknown;
  pattern?: unknown;
  outcome?: unknown;
  priority?: unknown;
  enabled?: unknown;
  notes?: unknown;
};

export const EMAIL_RULE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const RULE_COLUMNS = "id, slug, match_kind, pattern, outcome, priority, enabled, notes, updated_at, updated_by";

export class EmailRuleError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "EmailRuleError";
    this.code = code;
  }
}

/** 42501 → 403; validation / duplicate / CHECK → 400; else 500. */
export function emailRuleStatusFor(e: unknown): number {
  const code = e instanceof EmailRuleError ? e.code : undefined;
  const msg = e instanceof Error ? e.message : String(e);
  if (code === "42501" || /permission denied|row-level security/i.test(msg)) return 403;
  if (code === "validation" || code === "P0001" || code === "23505" || code === "23514") return 400;
  if (code === "not_found") return 404;
  return 500;
}

/**
 * Validate a create (all = true) or partial update. Returns only known columns.
 * The actor columns are deliberately absent: the database sets them.
 */
export function cleanEmailRuleInput(body: EmailRuleInput | null, all: boolean): Record<string, unknown> {
  const b = body ?? {};
  const out: Record<string, unknown> = {};
  const bad = (m: string) => new EmailRuleError(m, "validation");

  if (all) {
    const slug = typeof b.slug === "string" ? b.slug.trim().toLowerCase() : "";
    if (!EMAIL_RULE_SLUG_RE.test(slug)) throw bad("name must be 2-49 lower-case letters, digits or dashes");
    out.slug = slug;
  }
  if (all || b.match_kind !== undefined) {
    if (!(EMAIL_RULE_MATCH_KINDS as readonly unknown[]).includes(b.match_kind)) throw bad("unknown match kind");
    out.match_kind = b.match_kind;
  }
  if (all || b.pattern !== undefined) {
    const pattern = typeof b.pattern === "string" ? b.pattern.trim().toLowerCase() : "";
    if (pattern.length < 2 || pattern.length > 200) throw bad("pattern must be 2-200 characters");
    if (/[\r\n]/.test(pattern)) throw bad("pattern must be one line");
    out.pattern = pattern;
  }
  if (all || b.outcome !== undefined) {
    if (!(EMAIL_RULE_OUTCOMES as readonly unknown[]).includes(b.outcome)) throw bad("unknown outcome");
    out.outcome = b.outcome;
  }
  if (b.priority !== undefined) {
    const n = Number(b.priority);
    if (!Number.isInteger(n) || n < 0 || n > 10000) throw bad("order must be a whole number from 0 to 10000");
    out.priority = n;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") throw bad("enabled must be true or false");
    out.enabled = b.enabled;
  }
  if (b.notes !== undefined) {
    const notes = typeof b.notes === "string" ? b.notes.trim().slice(0, 500) : "";
    out.notes = notes || null;
  }
  if (!all && Object.keys(out).length === 0) throw bad("nothing to change");
  return out;
}

function fail(error: { message: string; code?: string }): never {
  throw new EmailRuleError(error.message, error.code);
}

export async function listEmailRules(sb: SupabaseClient): Promise<EmailRule[]> {
  const { data, error } = await sb
    .from("inbound_email_rules")
    .select(RULE_COLUMNS)
    .order("priority", { ascending: true })
    .order("slug", { ascending: true });
  if (error) fail(error);
  return (data ?? []) as EmailRule[];
}

export async function createEmailRule(sb: SupabaseClient, body: EmailRuleInput | null): Promise<EmailRule> {
  const row = cleanEmailRuleInput(body, true);
  const { data, error } = await sb.from("inbound_email_rules").insert(row).select(RULE_COLUMNS).single();
  if (error) fail(error);
  return data as EmailRule;
}

export async function updateEmailRule(sb: SupabaseClient, id: string, body: EmailRuleInput | null): Promise<EmailRule> {
  const patch = cleanEmailRuleInput(body, false);
  const { data, error } = await sb.from("inbound_email_rules").update(patch).eq("id", id).select(RULE_COLUMNS).maybeSingle();
  if (error) fail(error);
  if (!data) throw new EmailRuleError("rule not found", "not_found");
  return data as EmailRule;
}

export async function deleteEmailRule(sb: SupabaseClient, id: string): Promise<void> {
  const { data, error } = await sb.from("inbound_email_rules").delete().eq("id", id).select("id").maybeSingle();
  if (error) fail(error);
  if (!data) throw new EmailRuleError("rule not found", "not_found");
}

export type EmailReportRow = {
  decision_id: string;
  sorted_at: string;
  gmail_thread_id: string;
  stage: string;
  skip_reason: string | null;
  rule_slug: string | null;
  outcome: string | null;
  confidence: number | null;
  would_action: string | null;
  would_task_title: string | null;
  desk_name: string | null;
  route_rule: string | null;
  cap_state: string | null;
  error: string | null;
  bot_trace: "no_cockpit_trace" | "acted" | "no_action";
  agree: boolean | null;
};

const REPORT_COLUMNS =
  "decision_id, sorted_at, gmail_thread_id, stage, skip_reason, rule_slug, outcome, confidence, would_action, " +
  "would_task_title, desk_name, route_rule, cap_state, error, bot_trace, agree";

/** Plain-language tallies for the top of the report. */
export function emailReportCounts(rows: readonly EmailReportRow[]): Record<string, number> {
  const c: Record<string, number> = {
    Sorted: rows.length,
    Skipped: 0,
    "Create task": 0,
    "Ask the operator": 0,
    FYI: 0,
    Nothing: 0,
    "Over a limit": 0,
    "Agree with bot": 0,
    "Disagree with bot": 0,
    "No bot trace": 0,
  };
  for (const r of rows) {
    if (r.stage === "skip") c.Skipped++;
    else if (r.would_action === "would_create_task") c["Create task"]++;
    else if (r.would_action === "would_ask_joe") c["Ask the operator"]++;
    else if (r.would_action === "would_fyi") c.FYI++;
    else c.Nothing++;
    if (r.cap_state === "dup_open_task" || r.cap_state === "capped_hourly") c["Over a limit"]++;
    if (r.agree === true) c["Agree with bot"]++;
    else if (r.agree === false) c["Disagree with bot"]++;
    else c["No bot trace"]++;
  }
  return c;
}

export async function loadEmailReport(sb: SupabaseClient, days: number): Promise<EmailReportRow[]> {
  const d = Math.max(1, Math.min(31, Math.trunc(Number.isFinite(days) ? days : 7)));
  const since = new Date(Date.now() - d * 86_400_000).toISOString();
  const { data, error } = await sb
    .from("inbound_route_comparison_v")
    .select(REPORT_COLUMNS)
    .gte("sorted_at", since)
    .order("sorted_at", { ascending: false })
    .limit(500);
  if (error) fail(error);
  return (data ?? []) as unknown as EmailReportRow[];
}
