// X (Twitter) weighted tweet length — T#######.
//
// X does not count raw characters. It counts a "weighted" length (twitter-text v3 config):
//   - the text is NFC-normalized first;
//   - every URL counts as 23 (t.co wrapping), whatever its real length;
//   - a code point in the Latin/punctuation ranges below weighs 1;
//   - every other code point (CJK, most symbols) weighs 2;
//   - an emoji grapheme (incl. ZWJ sequences, skin tones, flags) weighs 2 in total.
// The limit is 280 weighted characters.
//
// The publisher used to slice content_body to 280 RAW characters, which cut the tail
// off approved UTM links (a 314-raw / 204-weighted post lost
// "medium=social&utm_campaign=cockpit"). The publisher now measures with this helper
// and either sends the full approved text or fails the row — it never truncates.
//
// Keep this file dependency-free: it is imported by the Deno edge function and by the
// node:test suite (tests/x-tweet-length.test.mjs).

export const X_MAX_WEIGHTED_LENGTH = 280;
export const X_URL_WEIGHT = 23;

// twitter-text v3 ranges that weigh 1 (everything else weighs 2).
const WEIGHT_ONE_RANGES: Array<[number, number]> = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];

// URLs X auto-links: explicit http(s):// and www. links, plus bare domains on common
// TLDs (X links "example.com/x" too). Trailing sentence punctuation is not part of
// the link, matching X's behavior.
const URL_RE =
  /\b(?:https?:\/\/[^\s<>"]+|www\.[^\s<>"]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|io|ai|net|org|co|dev|app|us|me|info|biz|tv|xyz)\b(?:\/[^\s<>"]*)?)/gi;
const TRAILING_PUNCT_RE = /[.,;:!?'")\]]+$/;

const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function codePointWeight(cp: number): number {
  for (const [lo, hi] of WEIGHT_ONE_RANGES) {
    if (cp >= lo && cp <= hi) return 1;
  }
  return 2;
}

function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  if (!Seg) return Array.from(s);
  return Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment);
}

function weightOfPlainText(s: string): number {
  let total = 0;
  for (const g of graphemes(s)) {
    if (EMOJI_RE.test(g)) {
      total += 2;
      continue;
    }
    for (const ch of g) total += codePointWeight(ch.codePointAt(0) ?? 0);
  }
  return total;
}

/** Find the URLs X will wrap, as [start, end) offsets into the NFC-normalized text. */
export function findXUrls(text: string): Array<{ url: string; start: number; end: number }> {
  const out: Array<{ url: string; start: number; end: number }> = [];
  const norm = text.normalize("NFC");
  for (const m of norm.matchAll(URL_RE)) {
    const raw = m[0];
    const trimmed = raw.replace(TRAILING_PUNCT_RE, "");
    if (!trimmed) continue;
    const start = m.index ?? 0;
    out.push({ url: trimmed, start, end: start + trimmed.length });
  }
  return out;
}

/** X-weighted length of a tweet body: URLs count 23, emoji 2, CJK 2, Latin 1. */
export function xWeightedLength(text: string): number {
  const norm = (text ?? "").normalize("NFC");
  let total = 0;
  let cursor = 0;
  for (const u of findXUrls(norm)) {
    total += weightOfPlainText(norm.slice(cursor, u.start));
    total += X_URL_WEIGHT;
    cursor = u.end;
  }
  total += weightOfPlainText(norm.slice(cursor));
  return total;
}

export type XTextCheck =
  | { ok: true; text: string; weighted: number; raw: number }
  | { ok: false; reason: string; weighted: number; raw: number };

/**
 * Decide what the publisher may send. Never truncates: the full approved text is sent
 * when it fits X's weighted limit, otherwise the row must fail with `reason`.
 */
export function checkXPostText(body: string | null | undefined): XTextCheck {
  const text = body ?? "";
  const raw = Array.from(text).length;
  if (text.trim().length === 0) return { ok: false, reason: "empty_text", weighted: 0, raw };
  const weighted = xWeightedLength(text);
  if (weighted > X_MAX_WEIGHTED_LENGTH) {
    return {
      ok: false,
      reason:
        `too_long: x_weighted_length=${weighted} > ${X_MAX_WEIGHTED_LENGTH} (raw=${raw}); ` +
        "not posting a truncated tweet — shorten the approved copy",
      weighted,
      raw,
    };
  }
  return { ok: true, text, weighted, raw };
}
