/**
 * Add existing contacts to a campaign by hand (T#######).
 *
 * Shared by `POST /cockpit/api/campaign-members` (bulk body) and the two
 * search routes. Pure enough to unit-test with a fake Supabase client: no `@/`
 * imports, only type imports.
 *
 * What this does NOT do, on purpose (task T####### §Behavior 7–8):
 *  - It never updates an existing membership. A re-add hits the unique index
 *    and is reported as `already_member` with the current status, so a
 *    disqualified / unsubscribed member stays that way.
 *  - It sends nothing and calls no Resend / Smartlead API. For a campaign with
 *    `metadata.resend.segment_id` a database trigger queues each new member and
 *    the newsletter-list-sync job copies them to the segment (T#######).
 *  - It writes through the caller's session client, so RLS applies and the DB
 *    triggers (`campaign_members_relationship_guard_biu`, which also refuses a
 *    newsletter unsubscribe / complaint on a cold campaign with no override (T#######),
 *    `campaign_members_sdr_candidate_guard_bi`) still decide.
 */

export type AddResultStatus =
  | "added"
  | "already_member"
  | "blocked_relationship"
  | "blocked_newsletter_opt_out"
  | "sdr_rejected"
  | "error";

export type AddResult = {
  contact_id: string;
  status: AddResultStatus;
  /** Stable machine code, e.g. `relationship_warm`, `sdr_sibling_campaign_member`. */
  code: string;
  /** Plain-words line for the operator. */
  message: string;
  member_id?: string | null;
  member_status?: string | null;
  relationship?: string | null;
  /** True when the add went in via an explicit "Add anyway". */
  override?: boolean;
};

export type MappedError = {
  status: Exclude<AddResultStatus, "added" | "already_member">;
  code: string;
  message: string;
  relationship?: string | null;
};

const RELATIONSHIP_WORDS: Record<string, string> = {
  warm: "a warm relationship",
  partner: "a partner",
  customer: "a customer",
  personal: "a personal contact",
};

const LEVEL_WORDS: Record<string, string> = {
  contact: "This person is",
  canonical_contact: "This person (via their main record) is",
  account: "Their company is",
};

const SDR_REASON_WORDS: Record<string, string> = {
  existing_account: "Someone at this company is already on this campaign.",
  sibling_campaign_member:
    "Someone at this company is already on a sibling campaign.",
  domain_mismatch: "The company's domain does not match this campaign's rules.",
  source_url_domain_mismatch:
    "The company's domain does not match this campaign's rules.",
  geo_mismatch: "The company is outside this campaign's geography.",
  product_platform: "The company is a product platform this campaign skips.",
  missing_source_url: "This campaign needs a source link for each prospect.",
};

const SDR_VERDICT_WORDS: Record<string, string> = {
  skip_existing_member: "Someone at this company is already on this campaign.",
  skipped_sibling_campaign:
    "Someone at this company is already on a sibling campaign.",
  reuse: "Someone at this company is already on this campaign.",
  uncertain: "This campaign's prospect rules could not confirm the company.",
  reject: "This campaign's prospect rules refused the company.",
};

/**
 * Map a Postgres / PostgREST error from a `campaign_members` insert to a
 * stable code and a plain-words message. Raw text never reaches the UI as the
 * primary message; it stays in the server log.
 */
export function mapCampaignMemberError(err: {
  code?: string | null;
  message?: string | null;
}): MappedError {
  const msg = String(err?.message || "");

  // T####### — newsletter_opted_out: newsletter_opt_out=unsubscribe (contact <uuid>) — …
  // Never overridable, so it must not map to blocked_relationship (which offers "Add anyway").
  const opt = /newsletter_opted_out:\s*newsletter_opt_out=(\w+)/i.exec(msg);
  if (opt || /newsletter_opted_out/i.test(msg)) {
    const kind = opt?.[1]?.toLowerCase() || "unsubscribe";
    const what = kind === "complaint" ? "marked the newsletter as spam" : "unsubscribed from the newsletter";
    return {
      status: "blocked_newsletter_opt_out",
      code: `newsletter_opt_out_${kind}`,
      message: `This person ${what}, so cold outreach leaves them out. This cannot be overridden.`,
    };
  }

  // outreach_blocked: relationship=warm (contact <uuid>) — pass metadata...
  const rel = /outreach_blocked:\s*relationship=(\w+)\s*\((\w+)?/i.exec(msg);
  if (rel || /outreach_blocked/i.test(msg)) {
    const relationship = rel?.[1]?.toLowerCase() || null;
    const level = rel?.[2]?.toLowerCase() || "contact";
    const who = LEVEL_WORDS[level] || LEVEL_WORDS.contact;
    const what = relationship
      ? RELATIONSHIP_WORDS[relationship] || `marked ${relationship}`
      : "not a cold contact";
    return {
      status: "blocked_relationship",
      code: relationship ? `relationship_${relationship}` : "relationship_blocked",
      message: `${who} ${what}, so outreach lists skip them.`,
      relationship,
    };
  }

  // sdr_candidate_rejected: <verdict> reason=<reason> account_id=<uuid>
  const sdr = /sdr_candidate_rejected:\s*(\w+)\s+reason=(\w*)/i.exec(msg);
  if (sdr || /sdr_candidate_rejected/i.test(msg)) {
    const verdict = sdr?.[1]?.toLowerCase() || "reject";
    const reason = sdr?.[2]?.toLowerCase() || "";
    const message =
      SDR_REASON_WORDS[reason] ||
      SDR_VERDICT_WORDS[verdict] ||
      "This campaign's prospect rules refused this person.";
    return {
      status: "sdr_rejected",
      code: `sdr_${reason || verdict}`,
      message,
    };
  }

  if (err?.code === "42501" || /row-level security|permission denied/i.test(msg)) {
    return {
      status: "error",
      code: "not_allowed",
      message: "You do not have access to add this person to this campaign.",
    };
  }
  if (err?.code === "23503") {
    return {
      status: "error",
      code: "not_found",
      message: "This person or campaign no longer exists.",
    };
  }
  return {
    status: "error",
    code: "insert_failed",
    message: "Could not add this person. Try again or check the logs.",
  };
}

/** Campaigns hidden from the "Add to campaign" picker. */
export const HIDDEN_CAMPAIGN_STATUSES = new Set(["archived", "completed"]);

export function isPickableCampaign(c: { status?: string | null }): boolean {
  return !HIDDEN_CAMPAIGN_STATUSES.has(String(c.status || "").toLowerCase());
}

/** True when the campaign feeds a Resend segment (newsletter audience). */
export function hasResendSegment(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  const resend = metadata?.resend;
  if (!resend || typeof resend !== "object") return false;
  const seg = (resend as Record<string, unknown>).segment_id;
  return typeof seg === "string" && seg.trim().length > 0;
}

export const SENDING_LIST_NOTE =
  "New members are copied to the email sending list in the next minutes. Anyone who opted out or has no usable email is skipped. The campaign page shows where each person stands. Nothing was sent.";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** Dedupe + validate a list of ids from a request body. */
export function cleanIds(raw: unknown, max = 100): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    const id = String(v ?? "").trim().toLowerCase();
    if (!isUuid(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

type PgError = { code?: string | null; message?: string | null } | null;
type PgResult<T> = { data: T | null; error: PgError };

/**
 * The slice of the Supabase client this module uses. Kept structural so a
 * test can pass a fake.
 */
export type MembersClient = {
  from(table: string): {
    insert(row: Record<string, unknown>): {
      select(cols: string): {
        maybeSingle(): PromiseLike<PgResult<Record<string, unknown>>>;
      };
    };
    select(cols: string): {
      eq(col: string, val: string): {
        in(
          col: string,
          vals: string[],
        ): PromiseLike<PgResult<Record<string, unknown>[]>>;
      };
    };
  };
};

export type OverrideActor = { user_id: string; email?: string | null };

/**
 * Insert one membership per contact, independently: one refusal never stops
 * the rest. `overrideIds` are contacts the operator explicitly confirmed with
 * "Add anyway" after seeing their names; only those get
 * `metadata.relationship_override=true` (+ who / when).
 */
export async function addContactsToCampaign(
  sb: MembersClient,
  campaignId: string,
  contactIds: string[],
  opts: {
    overrideIds?: string[];
    actor: OverrideActor;
    now?: () => Date;
  },
): Promise<AddResult[]> {
  const override = new Set((opts.overrideIds || []).map((s) => s.toLowerCase()));
  const now = opts.now || (() => new Date());

  // Pre-read existing memberships so an already-member is reported with its
  // real status and never touched (no insert attempt at all).
  const existing = new Map<string, { id: string; member_status: string | null }>();
  if (contactIds.length > 0) {
    const { data } = await sb
      .from("campaign_members")
      .select("id, contact_id, member_status")
      .eq("campaign_id", campaignId)
      .in("contact_id", contactIds);
    for (const r of data || []) {
      if (r.contact_id) {
        existing.set(String(r.contact_id), {
          id: String(r.id),
          member_status: (r.member_status as string | null) ?? null,
        });
      }
    }
  }

  const results: AddResult[] = [];
  for (const contactId of contactIds) {
    const prior = existing.get(contactId);
    if (prior) {
      results.push(alreadyMember(contactId, prior.id, prior.member_status));
      continue;
    }
    const isOverride = override.has(contactId);
    const metadata: Record<string, unknown> = { added_via: "cockpit_manual" };
    if (isOverride) {
      metadata.relationship_override = true;
      metadata.relationship_override_by = opts.actor.user_id;
      if (opts.actor.email) metadata.relationship_override_by_email = opts.actor.email;
      metadata.relationship_override_at = now().toISOString();
    }
    const { data, error } = await sb
      .from("campaign_members")
      .insert({
        campaign_id: campaignId,
        contact_id: contactId,
        // DB CHECK: targeted|contacted|engaged|qualified|booked|converted|disqualified
        member_status: "targeted",
        metadata,
      })
      .select("id, member_status")
      .maybeSingle();
    if (error) {
      if (error.code === "23505") {
        // Raced with another add: still never touch the existing row.
        results.push(alreadyMember(contactId, null, null));
        continue;
      }
      const mapped = mapCampaignMemberError(error);
      results.push({ contact_id: contactId, ...mapped });
      continue;
    }
    results.push({
      contact_id: contactId,
      status: "added",
      code: isOverride ? "added_override" : "added",
      message: isOverride ? "Added (relationship override recorded)." : "Added.",
      member_id: data ? String(data.id) : null,
      member_status: (data?.member_status as string | null) ?? "targeted",
      override: isOverride || undefined,
    });
  }
  return results;
}

function alreadyMember(
  contactId: string,
  memberId: string | null,
  status: string | null,
): AddResult {
  const s = (status || "").toLowerCase();
  const message =
    s === "disqualified"
      ? "Already on this campaign as disqualified (unsubscribed or removed). Left unchanged."
      : status
        ? `Already on this campaign (${status}). Nothing changed.`
        : "Already on this campaign. Nothing changed.";
  return {
    contact_id: contactId,
    status: "already_member",
    code: s === "disqualified" ? "already_member_disqualified" : "already_member",
    message,
    member_id: memberId,
    member_status: status,
  };
}

export function summarizeResults(results: AddResult[]): Record<AddResultStatus, number> {
  const out: Record<AddResultStatus, number> = {
    added: 0,
    already_member: 0,
    blocked_relationship: 0,
    blocked_newsletter_opt_out: 0,
    sdr_rejected: 0,
    error: 0,
  };
  for (const r of results) out[r.status] += 1;
  return out;
}
