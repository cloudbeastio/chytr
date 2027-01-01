/**
 * T####### — relationship outreach guard (TS half).
 *
 * The SQL half is public.outreach_relationship_check(contact_id, account_id) and the
 * campaign_members_relationship_guard_biu backstop trigger in
 * supabase/migrations/(earlier migration).
 * Every outreach / list-pull path asks that function first and turns a blocked
 * answer into a clean skip with reason "relationship=<x>" — never an insert.
 */

export const RELATIONSHIPS = ["cold", "warm", "partner", "customer", "personal"] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

/** Relationships that are never pulled into outreach without an explicit override. */
export const OUTREACH_BLOCKED_RELATIONSHIPS: readonly Relationship[] = [
  "warm",
  "partner",
  "customer",
  "personal",
];

export type OutreachRelationshipCheck = {
  blocked: boolean;
  relationship: string;
  level: "contact" | "canonical_contact" | "account" | null;
  entity_id: string | null;
  note: string | null;
  reason: string | null;
};

export type RelationshipSkip = {
  skipped: true;
  verdict: "skipped_relationship";
  reason: string;
  relationship: string;
  relationship_level: OutreachRelationshipCheck["level"];
  relationship_entity_id: string | null;
  relationship_note: string | null;
  override_hint: string;
};

export function isOutreachBlocked(relationship: string | null | undefined): boolean {
  if (relationship == null) return false;
  return (OUTREACH_BLOCKED_RELATIONSHIPS as readonly string[]).includes(String(relationship));
}

/**
 * Turn an outreach_relationship_check answer into the skip payload the MCP tools
 * return, or null when the row may proceed. `override` = the caller passed
 * relationship_override=true (recorded on the member's metadata).
 */
export function relationshipSkip(
  check: Partial<OutreachRelationshipCheck> | null | undefined,
  override = false,
): RelationshipSkip | null {
  if (override || !check) return null;
  const rel = check.relationship != null ? String(check.relationship) : "cold";
  if (!(check.blocked === true || isOutreachBlocked(rel))) return null;
  return {
    skipped: true,
    verdict: "skipped_relationship",
    reason: check.reason ?? `relationship=${rel}`,
    relationship: rel,
    relationship_level: check.level ?? null,
    relationship_entity_id: check.entity_id ?? null,
    relationship_note: check.note ?? null,
    override_hint: "pass relationship_override=true (with relationship_override_reason) to add anyway",
  };
}

/**
 * T####### — newsletter opt-outs stay off cold outreach (one way only).
 *
 * The SQL half is public.outreach_newsletter_opt_out_check(contact_id) and the opt-out
 * branch of campaign_members_relationship_guard_trg in
 * supabase/migrations/(earlier migration).
 * A contact (or its canonical / same-email contact) with a newsletter unsubscribe or
 * complaint is never added to a cold campaign. relationship_override does NOT get past
 * it. A plain bounce does not block. Newsletter campaigns keep their own rules.
 */
export type NewsletterOptOutCheck = {
  blocked: boolean;
  kind: "unsubscribe" | "complaint" | null;
  level: "contact" | "canonical_contact" | "same_email" | null;
  entity_id: string | null;
  at: string | null;
  reason: string | null;
};

export type NewsletterOptOutSkip = {
  skipped: true;
  verdict: "skipped_newsletter_opt_out";
  reason: string;
  newsletter_opt_out: string;
  newsletter_opt_out_level: NewsletterOptOutCheck["level"];
  newsletter_opt_out_entity_id: string | null;
  overridable: false;
};

/** True when a campaign feeds a newsletter (a Resend segment, or the default newsletter). */
export function isNewsletterCampaign(metadata: Record<string, unknown> | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  if (Object.prototype.hasOwnProperty.call(metadata, "newsletter_default")) return true;
  const resend = metadata.resend;
  if (!resend || typeof resend !== "object") return false;
  const seg = (resend as Record<string, unknown>).segment_id;
  return typeof seg === "string" && seg.trim().length > 0;
}

/**
 * Turn an outreach_newsletter_opt_out_check answer into the skip the MCP tools return,
 * or null when the row may proceed. There is deliberately no override argument.
 */
export function newsletterOptOutSkip(
  check: Partial<NewsletterOptOutCheck> | null | undefined,
): NewsletterOptOutSkip | null {
  if (!check || check.blocked !== true) return null;
  const kind = check.kind != null ? String(check.kind) : "unsubscribe";
  return {
    skipped: true,
    verdict: "skipped_newsletter_opt_out",
    reason: check.reason ?? `newsletter_opt_out=${kind}`,
    newsletter_opt_out: kind,
    newsletter_opt_out_level: check.level ?? null,
    newsletter_opt_out_entity_id: check.entity_id ?? null,
    overridable: false,
  };
}
