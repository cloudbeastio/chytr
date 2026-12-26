/**
 * PR-link resolution for approval cards (the operator, 2026-08-09).
 *
 * Context: the 2026-08-09 memory `pr-merge-requires-approval-with-link` makes
 * every non-routine agent PR arrive as a Cockpit approval carrying the PR link
 * in `metadata.pr_url`. Nothing in the approvals UI ever read that key, so those
 * cards rendered as IRAC prose with an unclickable URL buried in it.
 *
 * This module is the single place that decides *whether a card fronts a PR* and
 * *what its link should say*, so `ApprovalsList`, `SwipeCard` and `SwipeDetail`
 * cannot drift from each other (the failure mode the `Irac.tsx` extraction note
 * already calls out for IRAC rendering).
 *
 * Deliberately NOT in scope: merging the PR on approve. Merge authority is gated
 * by the task↔PR-lifecycle program's D-the operator decisions
 * (`(internal design doc)`) — this module
 * only ever produces a link to open in a new tab.
 */

/**
 * `item_type` for a card whose whole purpose is "merge this PR".
 *
 * `approvals.item_type` is free text — there is no CHECK constraint and no enum
 * (verified against prod 2026-08-09: the only CHECK on `public.approvals` is
 * `approvals_status_check`). So a producer can mint `pr_merge` today with no
 * migration; this constant just keeps the UI's spelling of it in one place.
 */
export const PR_MERGE_ITEM_TYPE = "pr_merge";

export type PrLink = {
  /** The href — always http(s), never a `javascript:`/`data:` scheme. */
  url: string;
  /** `owner/name` when known. */
  repo: string | null;
  /** The PR number when known. */
  prNumber: number | null;
  /** Button text body: `owner/name#501` → `#501` → `View PR`. */
  label: string;
};

/** Only http(s) links are ever rendered as an href — `metadata` is producer-supplied
 * jsonb, so a `javascript:` value must never reach an anchor. */
function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

function asPrNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string") {
    const m = value.trim().match(/^#?(\d+)$/);
    if (m) return Number(m[1]);
  }
  return null;
}

function asRepo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^[\w.-]+\/[\w.-]+$/.test(trimmed) ? trimmed : null;
}

/** Recover `owner/repo` + number from a GitHub PR URL when metadata omits them
 * (older producers only wrote `pr_url`). */
function fromGithubUrl(url: string): { repo: string | null; prNumber: number | null } {
  const m = url.match(
    /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/,
  );
  if (!m) return { repo: null, prNumber: null };
  return { repo: m[1], prNumber: Number(m[2]) };
}

export function prLinkLabel(repo: string | null, prNumber: number | null): string {
  if (repo && prNumber != null) return `${repo}#${prNumber}`;
  if (prNumber != null) return `#${prNumber}`;
  if (repo) return repo;
  return "View PR";
}

/**
 * Resolve the PR link a card carries, or null when it fronts no PR.
 *
 * Reads `metadata.pr_url` (required), plus `metadata.repo` / `metadata.pr_number`
 * for the label — falling back to parsing both out of a GitHub PR URL. Applies to
 * ANY `item_type`, not just `pr_merge`: the live cards that motivated this
 * (e.g. `453d51a2`, "Merge PR #501") were minted as `manual`.
 */
export function prLinkFromMetadata(metadata: unknown): PrLink | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const meta = metadata as Record<string, unknown>;
  const url = safeHttpUrl(meta.pr_url);
  if (!url) return null;
  const parsed = fromGithubUrl(url);
  const repo = asRepo(meta.repo) ?? parsed.repo;
  const prNumber = asPrNumber(meta.pr_number) ?? parsed.prNumber;
  return { url, repo, prNumber, label: prLinkLabel(repo, prNumber) };
}

export function prLinkFromApproval(a: {
  metadata?: Record<string, unknown> | null;
}): PrLink | null {
  return prLinkFromMetadata(a.metadata ?? null);
}

export function isPrMergeApproval(a: { item_type?: string | null }): boolean {
  return a.item_type === PR_MERGE_ITEM_TYPE;
}

/* ------------------------------------------------------------------ *
 * Bare-URL linkification — the fallback for producers that only put the
 * link inside IRAC prose (which is exactly what card 453d51a2 did).
 * ------------------------------------------------------------------ */

export type TextSegment = {
  text: string;
  /** Present when this segment is a link. */
  href?: string;
};

const URL_RE = /https?:\/\/[^\s<>"']+/g;

/** Trailing punctuation that reads as sentence punctuation, not part of the URL.
 * A trailing `)` is only trimmed when it has no opener inside the match, so
 * wiki-style `…/pull/501)` trims but `…/foo_(bar)` survives. */
function trimTrailingPunctuation(url: string): string {
  let out = url;
  for (;;) {
    const last = out[out.length - 1];
    if (!last) break;
    if (".,;:!?".includes(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      const opens = out.split(open).length - 1;
      const closes = out.split(last).length - 1;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

/**
 * Split prose into plain-text and link segments so a renderer can turn bare URLs
 * into anchors. Returns a single text segment when there is nothing to linkify,
 * so callers can render unchanged in the common case.
 */
export function linkifySegments(text: string): TextSegment[] {
  if (!text) return [];
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_RE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const url = trimTrailingPunctuation(raw);
    const href = safeHttpUrl(url);
    if (!href) continue;
    if (start > cursor) segments.push({ text: text.slice(cursor, start) });
    segments.push({ text: href, href });
    cursor = start + href.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments.length ? segments : [{ text }];
}
