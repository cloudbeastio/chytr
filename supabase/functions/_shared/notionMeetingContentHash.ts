/**
 * T####### — content hash for the Notion meeting poll.
 *
 * The poll mints extract work only when a page's Summary first becomes ready or
 * its content hash changes. A Date / Meeting name / other property edit bumps
 * last_edited_time but leaves this hash alone, so it is a no-op.
 *
 * Byte-identical to SQL public.notion_meeting_content_hash(text)
 * (migration 20261201171400): collapse every ASCII whitespace run to one space,
 * trim spaces, sha256, lowercase hex. Empty after normalisation → null (not ready).
 *
 * Dependency-free (WebCrypto only) so it runs under Deno and `node --test`.
 */

export function normalizeMeetingContent(text: string | null | undefined): string {
  return String(text ?? "").replace(/[ \t\n\r\f\v]+/g, " ").replace(/^ +| +$/g, "");
}

export async function meetingContentHash(
  summary: string | null | undefined,
  transcript?: string | null,
): Promise<string | null> {
  const s = normalizeMeetingContent(summary);
  if (!s) return null;
  // Transcript is optional: the poll reads only page properties today. When a
  // caller has the transcript it is folded in, so a transcript change also
  // counts as new content.
  const t = normalizeMeetingContent(transcript);
  const input = t ? `${s}\n\u0000transcript\u0000\n${t}` : s;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Dashless lowercase page id — the content-state table's key. */
export function plainNotionPageId(id: string): string {
  return String(id ?? "").trim().replace(/-/g, "").toLowerCase();
}
