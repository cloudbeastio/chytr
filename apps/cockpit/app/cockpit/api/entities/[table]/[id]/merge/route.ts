import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { normalizeEntityTable } from "@/lib/cbmainOps";
import {
  isEntityMergeTable,
  mergeApprovalEffect,
  mergeIrreversibilityWarning,
  num,
  singularMergeNoun,
  type EntityMergeTable,
} from "@/lib/entityMergeMint";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NamedRow = {
  id: string;
  name: string | null;
  slug?: string | null;
  email?: string | null;
  domain?: string | null;
  canonical_contact_id?: string | null;
};

/**
 * POST /cockpit/api/entities/:table/:id/merge — MINT a pending merge card.
 *
 * ============================================================================
 * THIS ROUTE DOES NOT MERGE ANYTHING. It cannot, and that is the design.
 * ============================================================================
 *
 * Same invariant as `/cockpit/api/projects/[id]/merge`: never-auto-merge
 * ((internal spec) Entity Resolution & Aliases). Accounts/contacts go through
 * `public.mint_entity_merge_card` — the canonical producer that stamps
 * `metadata.merge_decision` at mint so the operator's approve-click executes via
 * `approvals_on_approve_dispatch_trg` → `execute_entity_merge`.
 *
 * `table` must be accounts|contacts. The drawer's open record must be one
 * side of the pair.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ table: string; id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { table: rawTable, id } = await ctx.params;
  const table = normalizeEntityTable(rawTable);
  if (!table || !isEntityMergeTable(table)) {
    return jsonErr(
      `table "${rawTable}" does not support merge mint — allowed: accounts, contacts`,
      400,
    );
  }

  const drawerId = String(id ?? "").trim();
  if (!UUID_RE.test(drawerId)) return jsonErr("id must be a uuid", 400);

  const body =
    (await readJson<{ winner_id?: unknown; loser_id?: unknown; note?: unknown }>(
      request,
    )) || {};
  const winnerId = String(body.winner_id ?? "").trim();
  const loserId = String(body.loser_id ?? "").trim();
  const note =
    typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;

  if (!UUID_RE.test(winnerId) || !UUID_RE.test(loserId)) {
    return jsonErr("winner_id and loser_id are both required uuids", 400);
  }
  if (winnerId === loserId) {
    return jsonErr("winner_id and loser_id must differ", 400);
  }
  if (drawerId !== winnerId && drawerId !== loserId) {
    return jsonErr(
      `this ${singularMergeNoun(table)} (${drawerId}) must be either the winner or the loser of the merge`,
      400,
    );
  }

  try {
    const rows = await loadPair(auth.sb, table, winnerId, loserId);
    if (!rows.ok) return jsonErr(rows.error, rows.status);
    const { winner, loser } = rows;

    if (table === "contacts") {
      const tombstoneErr = contactTombstoneGuard(winner, loser);
      if (tombstoneErr) return jsonErr(tombstoneErr, 400);
    }

    // Idempotence: do not mint a twin pending card for the same pair.
    const { data: existing, error: existingErr } = await auth.sb
      .from("approvals")
      .select("id, status, created_at")
      .eq("item_type", "graph_entity_merge")
      .eq("status", "pending")
      .contains("metadata", {
        merge_decision: {
          record_table: table,
          winner_id: winnerId,
          loser_id: loserId,
        },
      })
      .limit(1)
      .maybeSingle();
    if (existingErr) throw new Error(existingErr.message);
    if (existing) {
      const { data: countsData } = await auth.sb.rpc("entity_merge_child_counts", {
        p_record_table: table,
        p_id: loserId,
      });
      return jsonOk({
        ok: true,
        minted: false,
        already_pending: true,
        approval_id: existing.id,
        item_type: "graph_entity_merge",
        status: "pending",
        record_table: table,
        winner: { id: winner.id, name: winner.name },
        loser: { id: loser.id, name: loser.name },
        child_counts: (countsData ?? {}) as Record<string, unknown>,
      });
    }

    const actor = `cockpit:${table}-drawer`;
    const source = `cockpit:${table}-drawer`;
    const winLabel = labelOf(table, winner);
    const loseLabel = labelOf(table, loser);
    const noun = singularMergeNoun(table);

    const payload: Record<string, unknown> = {
      record_table: table,
      winner_id: winnerId,
      loser_id: loserId,
      actor,
      decided_by: auth.user.id,
      owner_user_id: auth.user.id,
      match_evidence: {
        source,
        method: "human-selected",
        note,
        winner: snapshot(table, winner),
        loser: snapshot(table, loser),
      },
      irac: {
        issue: `Should ${noun} "${loseLabel}" be merged into "${winLabel}"?`,
        rules: [
          "Never auto-merge — a human confirms every merge ((internal spec), Entity Resolution & Aliases).",
          table === "accounts"
            ? "An accounts merge DELETES the loser after reparent; there is no undo."
            : "A contacts merge tombstones the loser (canonical_contact_id) and reparents children.",
          "Children move via entity_merge_child_registry — the same set execute_entity_merge reparents.",
          "Field backfill only fills blank winner fields (execute_entity_merge 1.2); winner values win ties.",
          mergeIrreversibilityWarning(table),
          mergeApprovalEffect(table),
        ],
        analysis: [
          `Winner: "${winLabel}" (${winner.id}).`,
          `Loser: "${loseLabel}" (${loser.id}).`,
          table === "accounts" && winner.domain
            ? `Winner domain: ${winner.domain}.`
            : table === "contacts" && winner.email
              ? `Winner email: ${winner.email}.`
              : "Winner identity fields inspected in Cockpit drawer.",
          table === "accounts" && loser.domain
            ? `Loser domain: ${loser.domain}.`
            : table === "contacts" && loser.email
              ? `Loser email: ${loser.email}.`
              : "Loser identity fields inspected in Cockpit drawer.",
          "The pair was chosen by a human in the entity drawer; no fuzzy match was applied and none is implied.",
          note ? `Operator note: ${note}` : "No operator note attached.",
        ],
        conclusion:
          "Proposed for the operator's decision. Confidence: mechanics certain; whether these two rows are the same identity is the human judgement this card collects.",
        confidence: "high",
      },
    };
    if (note) payload.reason = note;

    const { data: minted, error: mintErr } = await auth.sb.rpc(
      "mint_entity_merge_card",
      { p_payload: payload },
    );
    if (mintErr) {
      // Suppression / auth / contract raises — surface verbatim.
      return jsonErr(mintErr.message, 409);
    }

    const result = (minted ?? {}) as Record<string, unknown>;
    if (result.ok !== true || typeof result.approval_id !== "string") {
      return jsonErr(
        `mint_entity_merge_card returned unexpected payload: ${JSON.stringify(result)}`,
        500,
      );
    }

    return jsonOk({
      ok: true,
      minted: true,
      approval_id: result.approval_id,
      item_type: "graph_entity_merge",
      status: "pending",
      title: typeof result.title === "string" ? result.title : undefined,
      record_table: table,
      winner: { id: winner.id, name: winner.name },
      loser: { id: loser.id, name: loser.name },
      child_counts: (result.child_counts ?? {}) as Record<string, unknown>,
      winner_matches_rule:
        typeof result.winner_matches_rule === "boolean"
          ? result.winner_matches_rule
          : undefined,
      child_total: num(
        (result.child_counts as Record<string, unknown> | undefined)?._total,
      ),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

async function loadPair(
  sb: SupabaseClient,
  table: EntityMergeTable,
  winnerId: string,
  loserId: string,
): Promise<
  | { ok: true; winner: NamedRow; loser: NamedRow }
  | { ok: false; error: string; status: number }
> {
  if (table === "accounts") {
    const { data, error } = await sb
      .from("accounts")
      .select("id, name, slug, domain")
      .in("id", [winnerId, loserId]);
    if (error) throw new Error(error.message);
    const byId = new Map((data ?? []).map((r) => [r.id, r as NamedRow]));
    const winner = byId.get(winnerId);
    const loser = byId.get(loserId);
    if (!winner) {
      return { ok: false, error: `no account with id ${winnerId}`, status: 404 };
    }
    if (!loser) {
      return { ok: false, error: `no account with id ${loserId}`, status: 404 };
    }
    return { ok: true, winner, loser };
  }

  const { data, error } = await sb
    .from("contacts")
    .select("id, full_name, slug, email, canonical_contact_id")
    .in("id", [winnerId, loserId]);
  if (error) throw new Error(error.message);
  const byId = new Map(
    (data ?? []).map((r) => {
      const row = r as {
        id: string;
        full_name: string | null;
        slug: string | null;
        email: string | null;
        canonical_contact_id: string | null;
      };
      return [
        row.id,
        {
          id: row.id,
          name: row.full_name,
          slug: row.slug,
          email: row.email,
          canonical_contact_id: row.canonical_contact_id,
        } satisfies NamedRow,
      ];
    }),
  );
  const winner = byId.get(winnerId);
  const loser = byId.get(loserId);
  if (!winner) {
    return { ok: false, error: `no contact with id ${winnerId}`, status: 404 };
  }
  if (!loser) {
    return { ok: false, error: `no contact with id ${loserId}`, status: 404 };
  }
  return { ok: true, winner, loser };
}

function contactTombstoneGuard(winner: NamedRow, loser: NamedRow): string | null {
  const loserCanon = canonOrSelf(loser);
  const winnerCanon = canonOrSelf(winner);
  if (loserCanon !== loser.id) {
    return `loser contact ${loser.id} is already merged into ${loserCanon}`;
  }
  if (winnerCanon !== winner.id) {
    return (
      `winner contact ${winner.id} is itself merged into ${winnerCanon} — ` +
      `merge into the canonical row instead`
    );
  }
  return null;
}

function canonOrSelf(row: NamedRow): string {
  const c = row.canonical_contact_id;
  return c && c.trim() ? c : row.id;
}

function labelOf(table: EntityMergeTable, row: NamedRow): string {
  if (row.name && row.name.trim()) return row.name.trim();
  if (table === "contacts" && row.email) return row.email;
  if (table === "accounts" && row.domain) return row.domain;
  if (row.slug) return row.slug;
  return row.id;
}

function snapshot(
  table: EntityMergeTable,
  row: NamedRow,
): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug ?? null,
    ...(table === "accounts" ? { domain: row.domain ?? null } : {}),
    ...(table === "contacts"
      ? {
          email: row.email ?? null,
          canonical_contact_id: row.canonical_contact_id ?? null,
        }
      : {}),
  };
}
