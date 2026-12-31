/**
 * Where each campaign member stands with the campaign's Resend segment (T#######).
 * Shapes of `newsletter_list_status` / `newsletter_list_add`, and their plain words. No `@/` imports, so it
 * runs in unit tests.
 */

export type ListState = "on_list" | "waiting" | "skipped" | "failed" | "removing" | "not_on_list";

export type ListMember = {
  member_id: string;
  contact_id: string | null;
  name: string;
  email: string | null;
  member_status: string | null;
  state: ListState;
  reason: string | null;
  detail: string | null;
  source: "hand" | "signup";
};

export type ListStatus =
  | { segment: false }
  | {
      segment: true;
      total: number;
      totals: Partial<Record<ListState, number>>;
      members: ListMember[];
      list_job: "on" | "off" | "missing";
      check: {
        requested_at: string;
        finished_at: string | null;
        in_segment: number | null;
        matched: number | null;
        error: string | null;
      } | null;
    };

export type ListAddResult = {
  ok: true;
  results: {
    member_id: string;
    result: "waiting" | "on_list" | "skipped" | "needs_override";
    reason?: string | null;
  }[];
};

export const LIST_STATE_LABELS: Record<ListState, string> = {
  on_list: "On the list",
  waiting: "Waiting",
  skipped: "Skipped",
  failed: "Failed",
  removing: "Being taken off",
  not_on_list: "Not on the sending list",
};

const REASONS: Record<string, string> = {
  no_person: "no contact, only a company",
  no_email: "no email",
  bad_email: "bad email address",
  disqualified: "disqualified",
  unsubscribe: "unsubscribed",
  bounce: "email bounced",
  complaint: "marked as spam",
  left_campaign: "left the campaign",
  segment_changed: "the campaign's segment changed",
  deleted_in_resend: "deleted in Resend",
  not_in_segment: "not in the Resend segment any more",
  resend_error: "Resend error",
  remove_error: "could not be taken off, Resend error",
};

export function listReason(reason: string | null | undefined, detail: string | null | undefined): string | null {
  const why = reason ? REASONS[reason] ?? reason.replace(/_/g, " ") : null;
  if (!detail) return why;
  return why ? `${why}: ${detail}` : detail;
}

/** The newsletter opt-out on a contact, as one sentence. Null when there is none. */
export function newsletterOptOutText(rec: Record<string, unknown>): string | null {
  const words: Record<string, string> = {
    unsubscribe: "Unsubscribed from the newsletter",
    bounce: "Newsletter email bounced",
    complaint: "Marked the newsletter as spam",
  };
  const kind = typeof rec.newsletter_opt_out === "string" ? rec.newsletter_opt_out : "";
  if (!words[kind]) return null;
  const at = typeof rec.newsletter_opt_out_at === "string" ? new Date(rec.newsletter_opt_out_at) : null;
  const on = at && !Number.isNaN(at.getTime())
    ? ` on ${at.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`
    : "";
  return `${words[kind]}${on}, reported by Resend. They cannot be added to a newsletter list. Other campaigns do not check this.`;
}
