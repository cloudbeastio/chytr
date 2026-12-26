export const CAMPAIGN_MEMBER_STATUSES = [
  "targeted",
  "contacted",
  "engaged",
  "qualified",
  "booked",
  "converted",
  "disqualified",
];

const BOOKING_REPLY_PATTERNS = [
  /\bbook(?:ed|ing)?\s+(?:a\s+)?(?:time|slot|call|meeting|demo|chat)\b/i,
  /\bsee you (?:on|at|then)\b/i,
  /\bworks for me\b/i,
  /\bconfirmed(?:\s+for|\s+on|\s+at)?\b/i,
  /\bcalendar invite\b/i,
  /\bschedul(?:ed|ing)\b/i,
];

export function replyTextLooksLikeMeetingBooked(text) {
  const t = String(text ?? "").trim();
  if (t.length < 12) return false;
  return BOOKING_REPLY_PATTERNS.some((re) => re.test(t));
}
