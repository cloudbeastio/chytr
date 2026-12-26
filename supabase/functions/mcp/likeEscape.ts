/**
 * L4: escape user text before embedding it in a PostgREST `like` / `ilike`
 * pattern, so `%`, `_` and `\` in tool input match literally instead of acting
 * as wildcards (a bare `%` otherwise turns a name filter into "match everything",
 * and crafted patterns into a slow scan).
 *
 * PostgREST additionally rewrites every `*` in a like-pattern to `%` and offers
 * no escape for it, so a literal `*` is mapped to `_` (matches exactly one
 * character — which includes a real `*`) rather than becoming an unbounded wildcard.
 *
 * Pure module — unit-tested from tests/mcp-like-escape.test.mjs.
 */
export function escapeLikePattern(input: string): string {
  return String(input ?? "")
    .replace(/[\\%_]/g, (c) => `\\${c}`)
    .replace(/\*/g, "_");
}

/** `%<escaped input>%` — a literal substring match. */
export function containsPattern(input: string): string {
  return `%${escapeLikePattern(input)}%`;
}
