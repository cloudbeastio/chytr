/**
 * Contact canonical rollup — Phase 3, the collapse half of the search display
 * contract (§4.5 of (internal design doc)).
 *
 * `search_entities_resolve` (the SQL half, Phase 3 migration) returns
 * `canonical_record_id` + `matched_via_sub` per candidate row. This module turns
 * a list of those candidates into **one result per person, not one per address**
 * (D-the operator-1, the operator-resolved 2026-08-06) — keeping the best-scoring lane, pointing
 * `record_id` at the MASTER, and naming the sub that actually matched via
 * `matched_via.display` ("matched via user@example.com").
 *
 * WHY THIS FILE HAS NO IMPORTS. It is loaded by two runtimes: Deno (the Edge
 * functions, via entityMatchSearch.ts) and Node (tests/contact-canonical-phase3.test.mjs,
 * through Node 22's type stripping). Keeping it dependency-free — no
 * `npm:@supabase/supabase-js`, no Deno globals — is what lets the collapse be
 * executed for real by the test harness instead of asserted against as a string.
 * Do not add an import here without moving the tests.
 *
 * WHAT THIS FILE MUST NOT DO. It never filters a sub row out of the candidate
 * set (D8 — subs stay in the match index; removing them breaks matching on the
 * sub's address, which is the whole requirement). It never writes anything: the
 * write path keeps targeting the sub (D4). This is display only.
 */

/** One candidate as returned by `search_entities_resolve`, after CRM pivots. */
export type ResolvedCandidate = {
  entity_id: string;
  entity_type: string;
  canonical_name: string;
  similarity: number;
  record_table: string | null;
  record_id: string | null;
  summary: string | null;
  /** 'exact' | 'vector' — which lane produced the hit (Phase 3). */
  lane?: string | null;
  /** Master record id, from the RPC. Null/absent on a pre-Phase-3 database. */
  canonical_record_id?: string | null;
  /** True when the row that matched is a SUB of another record. */
  matched_via_sub?: boolean | null;
};

/** The contact columns the collapse needs, for both subs and masters. */
export type ContactIdentity = {
  id: string;
  full_name: string | null;
  email: string | null;
  summary: string | null;
  canonical_contact_id: string | null;
  canonical_link_kind: string | null;
};

/**
 * How a result was reached when the matching row was a sub.
 * `link_kind` is carried so a caller can weight the signal: an `alias_identity`
 * sub is a live address, a `merged` sub is a tombstone. Both redirect to the
 * master; only `alias_identity` may ever be offered as a "send to this address"
 * option (§4.5).
 */
export type MatchedVia = {
  identity_id: string;
  email: string | null;
  link_kind: string | null;
  display: string;
};

export type CollapsedEntity = ResolvedCandidate & { matched_via?: MatchedVia };

/** Only contacts have a canonical resolver today. Accounts are D-the operator-4, later. */
const CANONICAL_TABLE = "contacts";

/**
 * The master record id for a candidate.
 *
 * Prefers the RPC's `canonical_record_id`, then the contact row's own
 * `canonical_contact_id`, then the record itself. The second fallback is
 * deliberate: CI deploys Edge functions and migrations from the same merge but
 * not atomically, so this module can briefly run against a database whose
 * `search_entities_resolve` does not yet return the column. Falling back to the
 * contact row keeps the collapse correct across that window instead of silently
 * reverting to one-row-per-address.
 */
export function resolveCanonicalRecordId(
  row: ResolvedCandidate,
  contactsById: Map<string, ContactIdentity>,
): string | null {
  if (!row.record_id) return null;
  if (row.record_table !== CANONICAL_TABLE) return row.record_id;
  if (row.canonical_record_id) return row.canonical_record_id;
  const own = contactsById.get(row.record_id);
  return own?.canonical_contact_id ?? row.record_id;
}

/** A row is a sub when its own record id differs from its master's. */
function isSubHit(row: ResolvedCandidate, canonicalId: string | null): boolean {
  if (!row.record_id || !canonicalId) return false;
  if (row.record_table !== CANONICAL_TABLE) return false;
  return row.record_id !== canonicalId;
}

/**
 * Is `candidate` a better representative of its person than `incumbent`?
 *
 * Best score wins. **On a tie, the row that EXPLAINS THE QUERY wins** — the sub
 * whose own address is exactly what was searched. The tie is the common case,
 * because `search_entities_upsert_sidecar` consolidates a sub's email onto the
 * MASTER's aliases (§4.6 / C6): once it has run, searching `user@example.com`
 * matches the master's alias AND the sub's own row, both exactly, both at 1.0.
 * That is precisely the "bare second Jane Doe row" this feature exists to
 * remove — and §4.5's own worked example resolves it with `"lane": "exact",
 * "score": 1.0` AND a populated `matched_via`, i.e. the sub is what gets
 * reported as the route. Preferring the master there would collapse the rows
 * correctly but drop the `display` string in exactly the scenario the operator named.
 *
 * The promotion is scoped to an exact address match rather than "always prefer
 * the sub" (refinement from the #469 twin build): a plain NAME search also ties
 * at 1.0 — both rows carry the person's name — but there the master genuinely
 * matched on its own name, and annotating it "matched via user@example.com" would
 * mislead rather than inform. So when neither row explains the query, the
 * MASTER wins the tie and the result stays unannotated, deterministically —
 * independent of which row the RPC's `ORDER BY sim DESC, id` happened to emit
 * first. Nothing is lost either way: the displayed answer (record_id, name,
 * summary) is the MASTER regardless, and `entity_id` is separately pinned to
 * the master's index row below.
 */
function beats(
  candidate: { similarity: number; isSub: boolean; explainsQuery: boolean },
  incumbent: { similarity: number; isSub: boolean; explainsQuery: boolean },
): boolean {
  if (candidate.similarity !== incumbent.similarity) {
    return candidate.similarity > incumbent.similarity;
  }
  if (candidate.explainsQuery !== incumbent.explainsQuery) {
    return candidate.explainsQuery;
  }
  return !candidate.isSub && incumbent.isSub;
}

type Group = {
  /** Position of the first row seen for this person — preserves RPC ordering. */
  order: number;
  canonicalId: string | null;
  winner: ResolvedCandidate;
  winnerIsSub: boolean;
  winnerExplainsQuery: boolean;
  /**
   * The master's OWN index row, when it is among the candidates. `entity_id` is
   * the handle a caller passes to `entity_get`, so it is pinned to the master's
   * row whenever we have it — independently of which row won the score contest.
   * Otherwise a tie that the sub wins would hand back a sub's entity_id and the
   * follow-up card would be the sub's until Phase 2b's rollup lands everywhere.
   */
  masterEntityId: string | null;
};

/**
 * Collapse candidates to one row per person.
 *
 * Rows that are not canonical-resolvable (accounts, campaigns, deals,
 * mention-only rows with no `record_id`) pass through untouched and keep their
 * position. Contact rows sharing a master are folded into a single result whose
 * `record_id` is the MASTER and whose `matched_via` names the sub when a sub is
 * what matched.
 *
 * `query` is the raw search string; it scopes the tie-break (see `beats`).
 * Omitting it degrades safely: the collapse is identical, but a sub-address
 * search loses its "matched via …" annotation on the score tie.
 */
export function collapseOnCanonicalRecord(
  rows: ResolvedCandidate[],
  contactsById: Map<string, ContactIdentity>,
  query?: string,
): CollapsedEntity[] {
  const groups: Group[] = [];
  const byKey = new Map<string, Group>();
  const q = (query ?? "").trim().toLowerCase();

  rows.forEach((row, index) => {
    const canonicalId = resolveCanonicalRecordId(row, contactsById);
    const collapsible = row.record_table === CANONICAL_TABLE && !!canonicalId;
    // Non-collapsible rows get a key nothing else can share, so they survive
    // verbatim rather than being grouped by a null.
    const key = collapsible ? `${CANONICAL_TABLE}:${canonicalId}` : `row:${index}:${row.entity_id}`;
    const isSub = isSubHit(row, canonicalId);
    const subEmail = isSub && row.record_id
      ? contactsById.get(row.record_id)?.email?.trim().toLowerCase() ?? null
      : null;
    const explainsQuery = !!q && !!subEmail && subEmail === q;
    const existing = byKey.get(key);

    const isMasterRow = collapsible && !isSub && row.record_id === canonicalId;

    if (!existing) {
      const group: Group = {
        order: index,
        canonicalId,
        winner: row,
        winnerIsSub: isSub,
        winnerExplainsQuery: explainsQuery,
        masterEntityId: isMasterRow ? row.entity_id : null,
      };
      byKey.set(key, group);
      groups.push(group);
      return;
    }
    if (isMasterRow && !existing.masterEntityId) existing.masterEntityId = row.entity_id;
    if (
      beats(
        { similarity: row.similarity, isSub, explainsQuery },
        {
          similarity: existing.winner.similarity,
          isSub: existing.winnerIsSub,
          explainsQuery: existing.winnerExplainsQuery,
        },
      )
    ) {
      existing.winner = row;
      existing.winnerIsSub = isSub;
      existing.winnerExplainsQuery = explainsQuery;
    }
  });

  groups.sort((a, b) => a.order - b.order);

  return groups.map((group) => {
    const winner = group.winner;
    const canonicalId = group.canonicalId;

    if (winner.record_table !== CANONICAL_TABLE || !canonicalId) {
      // Untouched passthrough — but normalise the flag so a caller never sees
      // a SQL NULL where the contract promises a boolean.
      return { ...winner, matched_via_sub: winner.matched_via_sub === true };
    }

    const master = contactsById.get(canonicalId);
    const masterName = master?.full_name?.trim();
    const base: CollapsedEntity = {
      ...winner,
      // Follow-up handle points at the person, not the address (see Group).
      entity_id: group.masterEntityId ?? winner.entity_id,
      // The answer is the PERSON: the master's id and the master's name, even
      // when a sub is what matched.
      record_id: canonicalId,
      canonical_record_id: canonicalId,
      canonical_name: masterName || winner.canonical_name,
      summary: master?.summary ?? winner.summary,
      matched_via_sub: group.winnerIsSub,
    };

    if (!group.winnerIsSub || !winner.record_id) return base;

    const sub = contactsById.get(winner.record_id);
    const email = sub?.email?.trim() || null;
    // The address is the useful label; a sub with no email on file falls back to
    // its own name so `display` is never the empty string.
    const label = email ?? sub?.full_name?.trim() ?? winner.canonical_name;
    base.matched_via = {
      identity_id: winner.record_id,
      email,
      link_kind: sub?.canonical_link_kind ?? null,
      display: `matched via ${label}`,
    };
    return base;
  });
}
