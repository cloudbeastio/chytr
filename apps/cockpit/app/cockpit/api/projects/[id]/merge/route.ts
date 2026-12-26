import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import {
  PROJECT_MERGE_APPROVAL_EFFECT,
  PROJECT_MERGE_IRREVERSIBILITY_WARNING,
  childKeyLabel,
} from "@/lib/projectCleanup";
import { PROJECT_MERGE_BACKFILL_FIELDS } from "@/lib/projects";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ProjectRow = {
  id: string;
  name: string | null;
  slug: string | null;
  status: string | null;
  classification: string | null;
  account_id: string | null;
  created_at: string | null;
  updated_at: string | null;
} & Record<string, unknown>;

/**
 * Every column the card needs to describe the merge — identity, plus the FULL
 * backfill set `execute_entity_merge` copies from loser to winner.
 *
 * Widened 2026-08-09 (task dce44e94). It previously selected four of them, so
 * the card's winner/loser snapshots showed `status`, `classification` and
 * `account_id` and silently omitted the client account, the deal and campaign
 * links, the dates, the repo and — once party-roles Phase 1b landed — the end
 * customer and bill-to. the operator was approving an irreversible merge while being
 * shown a third of what it moves, and the party columns are precisely the ones
 * whose loss is unrecoverable and invisible: under the NULL rule a dropped
 * end-customer does not read as "unknown", it reads as "same as sold-to".
 */
const PROJECT_SELECT = [
  "id",
  "name",
  "slug",
  // `status` is identity-ish here, not a backfill column: the merge does NOT
  // copy it (a loser's `active` must never revive a `completed` winner), but
  // the card names it on both sides so the operator can see he is not merging a live
  // project into a closed one.
  "status",
  "created_at",
  "updated_at",
  ...PROJECT_MERGE_BACKFILL_FIELDS,
].join(", ");

/** Human labels for the backfill columns, for the card's inheritance preview. */
const FIELD_LABEL: Record<string, string> = {
  account_id: "sold-to account",
  client_account_id: "client account",
  deal_id: "deal",
  campaign_id: "campaign",
  classification: "classification",
  start_date: "start date",
  end_date: "end date",
  repo_url: "repo URL",
  end_customer_account_id: "end customer",
  bill_to_account_id: "bill-to",
};

const blank = (v: unknown): boolean =>
  v === null || v === undefined || String(v).trim() === "";

/**
 * Which fields the winner would INHERIT from the loser, mirroring the executor's
 * own rule exactly: copy only where the winner is blank and the loser is not
 * (`execute_entity_merge` 1.2). Fields where both sides differ and the winner is
 * already set are reported separately — those are the ones the merge KEEPS the
 * winner's value for, which is the half an operator is most likely to assume
 * works the other way round.
 */
function backfillPreview(winner: ProjectRow, loser: ProjectRow) {
  const inherits: string[] = [];
  const winnerKeeps: string[] = [];
  for (const field of PROJECT_MERGE_BACKFILL_FIELDS) {
    const w = winner[field];
    const l = loser[field];
    if (blank(l)) continue;
    if (blank(w)) inherits.push(FIELD_LABEL[field] ?? field);
    else if (String(w) !== String(l)) winnerKeeps.push(FIELD_LABEL[field] ?? field);
  }
  return { inherits, winnerKeeps };
}

const num = (v: unknown): number =>
  typeof v === "number" ? v : Number.parseInt(String(v ?? 0), 10) || 0;

function label(p: ProjectRow): string {
  return p.name || p.slug || p.id;
}

/** The subset of a row the card snapshots — identity + every backfill column. */
function snapshot(p: ProjectRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: p.id,
    name: p.name,
    slug: p.slug,
    status: p.status,
    created_at: p.created_at,
  };
  for (const field of PROJECT_MERGE_BACKFILL_FIELDS) out[field] = p[field] ?? null;
  return out;
}

/**
 * POST /cockpit/api/projects/[id]/merge — MINT a pending merge card.
 *
 * ============================================================================
 * THIS ROUTE DOES NOT MERGE ANYTHING. It cannot, and that is the design.
 * ============================================================================
 *
 * `public.execute_entity_merge`'s first parameter is `p_approval_id`: it is the
 * executor behind an APPROVED `graph_entity_merge` card, not a button endpoint.
 * Calling it directly from a UI would break two hard invariants at once —
 * never-auto-merge ((internal spec) "Entity Resolution & Aliases";
 * `(internal agent config)` common rule 4), and the irreversibility of a
 * projects merge specifically: PR #477 follows the ACCOUNTS pattern, so the
 * loser row is DELETED after reparent because projects have no
 * `canonical_project_id` to tombstone into. There is no undo.
 *
 * So this route writes one `pending` approvals row naming winner and loser,
 * carrying the child counts that will move and the irreversibility warning, and
 * stops. the operator's approve-click on that card is what executes.
 *
 * ---------------------------------------------------------------------------
 * The executor gate, and why this comment used to say the opposite
 * ---------------------------------------------------------------------------
 * When 7c-0c was first built, approving one of these cards did NOTHING.
 * `execute_entity_merge` had been allow-listed for `projects` in 7c-0b:
 *
 *     p_table IS NULL OR p_table NOT IN ('contacts', 'accounts', 'projects')
 *
 * but the dispatcher that calls it on the pending->approved flip --
 * `approvals_on_approve_dispatch_trg`, `entity_merge` branch -- had not moved
 * with it, and every branch of that dispatcher runs inside
 * `EXCEPTION WHEN OTHERS`. So the raise was folded into
 * `metadata.on_approve_result` and the card read `approved` having merged
 * nothing. Fail-safe, but silent.
 *
 * Fixed in `20260807034713_entity_merge_projects_executor_gate` (the operator,
 * 2026-08-07): the dispatcher gate and the contract's declared `enum_values`
 * are now in lockstep with the executor. **Approving a card minted here now
 * executes the merge for real**, which is why the card carries the
 * irreversibility warning as its headline rather than a caveat.
 *
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const projectId = id.trim();
  if (!UUID_RE.test(projectId)) return jsonErr("id must be a uuid", 400);

  const body =
    (await readJson<{ winner_id?: unknown; loser_id?: unknown; note?: unknown }>(
      request,
    )) || {};
  const winnerId = String(body.winner_id ?? "").trim();
  const loserId = String(body.loser_id ?? "").trim();

  if (!UUID_RE.test(winnerId) || !UUID_RE.test(loserId)) {
    return jsonErr("winner_id and loser_id are both required uuids", 400);
  }
  if (winnerId === loserId) {
    return jsonErr("winner_id and loser_id must differ", 400);
  }
  // The drawer's own project must be one side of the pair. Without this a
  // caller could mint a merge between two projects the open surface never
  // showed, and the counts in the dialog would be about neither of them.
  if (projectId !== winnerId && projectId !== loserId) {
    return jsonErr(
      `this project (${projectId}) must be either the winner or the loser of the merge`,
      400,
    );
  }

  try {
    const { data: rows, error: rowsErr } = await auth.sb
      .from("projects")
      .select(PROJECT_SELECT)
      .in("id", [winnerId, loserId]);
    if (rowsErr) throw new Error(rowsErr.message);

    // Cast through `unknown`: PROJECT_SELECT is now COMPUTED from
    // PROJECT_MERGE_BACKFILL_FIELDS rather than a string literal, so
    // supabase-js can no longer infer the row shape from it and types the
    // result as GenericStringError[]. The runtime shape is unchanged; only the
    // compile-time inference is lost.
    const byId = new Map(
      (rows as unknown as ProjectRow[] | null)?.map((r) => [r.id, r]) ?? [],
    );
    const winner = byId.get(winnerId);
    const loser = byId.get(loserId);
    if (!winner) return jsonErr(`no project with id ${winnerId}`, 404);
    if (!loser) return jsonErr(`no project with id ${loserId}`, 404);

    // Counts of the LOSER — those are the rows that move onto the winner.
    // Registry-driven (`entity_merge_child_counts`), which is the same
    // enumeration `execute_entity_merge` reparents from, so the card cannot
    // quote a set the executor does not use.
    const { data: countsData, error: countsErr } = await auth.sb.rpc(
      "entity_merge_child_counts",
      { p_record_table: "projects", p_id: loserId, p_blocking_only: false },
    );
    if (countsErr) throw new Error(countsErr.message);
    const childCounts = (countsData ?? {}) as Record<string, unknown>;
    const movingLines = Object.entries(childCounts)
      .filter(([k, v]) => k !== "_total" && !k.endsWith("_error") && num(v) > 0)
      .map(([k, v]) => `${childKeyLabel(k)}: ${num(v)}`);

    // Idempotence: a second click must not mint a twin card. (The stage-2
    // suppression trigger only covers a REJECTED prior card within 90 days —
    // it says nothing about one still pending.)
    const { data: existing, error: existingErr } = await auth.sb
      .from("approvals")
      .select("id, status, metadata, created_at")
      .eq("item_type", "graph_entity_merge")
      .eq("status", "pending")
      .contains("metadata", {
        merge_decision: {
          record_table: "projects",
          winner_id: winnerId,
          loser_id: loserId,
        },
      })
      .limit(1)
      .maybeSingle();
    if (existingErr) throw new Error(existingErr.message);
    if (existing) {
      return jsonOk({
        ok: true,
        minted: false,
        already_pending: true,
        approval_id: existing.id,
        item_type: "graph_entity_merge",
        status: "pending",
        winner: { id: winner.id, name: winner.name },
        loser: { id: loser.id, name: loser.name },
        child_counts: childCounts,
      });
    }

    const { inherits, winnerKeeps } = backfillPreview(winner, loser);

    const title = `Merge project "${label(loser)}" into "${label(winner)}"`;
    const effect =
      `Reparents ${num(childCounts._total)} child row(s) from "${label(loser)}" onto ` +
      `"${label(winner)}", then DELETES "${label(loser)}".` +
      (movingLines.length ? ` Moving — ${movingLines.join(", ")}.` : " Nothing to move.") +
      (inherits.length
        ? ` "${label(winner)}" also INHERITS ${inherits.join(", ")} from the loser.`
        : " No field values are inherited.") +
      (winnerKeeps.length
        ? ` It KEEPS its own ${winnerKeeps.join(", ")} — the loser's differing ` +
          `value(s) are discarded with the row.`
        : "");

    const metadata = {
      // The contract's enforced fields (title + these three) — checked at mint
      // by approvals_contract_validate_trg, and read by the dispatcher.
      merge_decision: {
        record_table: "projects",
        winner_id: winnerId,
        loser_id: loserId,
        proposed_by: `cockpit:${auth.user.email || auth.user.id}`,
        proposed_at: new Date().toISOString(),
      },
      match_evidence: {
        source: "cockpit:projects-drawer",
        method: "human-selected",
        note:
          typeof body.note === "string" && body.note.trim() ? body.note.trim() : null,
        winner: snapshot(winner),
        loser: snapshot(loser),
      },
      child_counts: childCounts,
      // The field half of the decision, alongside the child-row half. Named
      // fields rather than a count: "inherits 3 fields" does not tell the operator that
      // one of them is who receives the invoice.
      field_backfill: {
        inherits,
        winner_keeps: winnerKeeps,
        columns: PROJECT_MERGE_BACKFILL_FIELDS,
      },
      irac: {
        issue: `Should project "${label(loser)}" be merged into "${label(winner)}"?`,
        rules: [
          "Never auto-merge — a human confirms every merge ((internal spec), Entity Resolution & Aliases; (internal agent config) common rule 4).",
          "A projects merge follows the ACCOUNTS pattern: the loser is DELETED after reparent. Projects have no canonical_project_id, so there is nothing to tombstone into and nothing to reverse from (PR #477).",
          "The child set that moves is entity_merge_child_registry where record_table='projects' — the same rows execute_entity_merge reparents.",
          "Field values are backfilled onto the winner only where the winner's own value is blank (execute_entity_merge 1.2) — a merge never overwrites a value the winner already holds, and the loser's differing values die with the row.",
          "On the party columns (end customer, bill-to) an EMPTY value is the positive assertion \"same as the sold-to account\", not \"unknown\" (migration 20260809174600 §2) — so a party fact lost in a merge becomes a confident wrong claim rather than a gap.",
        ],
        analysis: [
          `Winner: "${label(winner)}" (${winner.status ?? "no status"}${winner.slug ? `, slug ${winner.slug}` : ", no slug"}).`,
          `Loser: "${label(loser)}" (${loser.status ?? "no status"}${loser.slug ? `, slug ${loser.slug}` : ", no slug"}).`,
          `${num(childCounts._total)} child row(s) would move${movingLines.length ? `: ${movingLines.join(", ")}` : ""}.`,
          inherits.length
            ? `The winner would inherit ${inherits.join(", ")} from the loser.`
            : "The winner would inherit no field values — it already holds a value for every field the loser sets, or the loser sets none.",
          winnerKeeps.length
            ? `The winner KEEPS its own ${winnerKeeps.join(", ")}; the loser's differing value(s) are discarded with the row. Check these are the ones worth keeping — this is the half of the merge that is not recoverable.`
            : "There is no field where the two rows hold different non-blank values, so nothing is discarded.",
          "The pair was chosen by a human in the Projects drawer; no fuzzy match was applied and none is implied.",
        ],
        conclusion:
          "Proposed for the operator's decision. Confidence: the mechanics are certain; whether these two rows are the same project is the human judgement this card exists to collect.",
      },
      card_display: {
        summary: "winner, loser, child counts that will move",
        endpoints: [
          { side: "winner", label: label(winner), id: winner.id },
          { side: "loser", label: label(loser), id: loser.id },
        ],
        effect,
        warning: `${PROJECT_MERGE_IRREVERSIBILITY_WARNING} ${PROJECT_MERGE_APPROVAL_EFFECT}`,
        child_counts: childCounts,
        field_backfill: { inherits, winner_keeps: winnerKeeps },
      },
      // What the approve-click will do, on the card itself — so the effect
      // travels with the decision rather than living only in this file.
      approval_effect: PROJECT_MERGE_APPROVAL_EFFECT,
      source: "cockpit:projects-drawer",
    };

    const { data: inserted, error: insErr } = await auth.sb
      .from("approvals")
      .insert({
        item_type: "graph_entity_merge",
        // The record that disappears — the subject of the decision.
        item_id: loserId,
        requested_by: "cockpit:projects-drawer",
        assigned_to: "human",
        status: "pending",
        title,
        summary: effect,
        owner_user_id: auth.user.id,
        metadata,
        // Read by approvals_on_approve_dispatch_trg on the pending→approved
        // flip. `stage2_action_hash` is deliberately NOT set: the suppression
        // trigger derives it, and a producer-supplied hash is never overwritten
        // — deriving it keeps this card in the same suppression namespace as
        // every other typed card.
        on_approve: [{ kind: "entity_merge" }],
      })
      .select("id, status, created_at")
      .maybeSingle();

    if (insErr) {
      // Includes the stage-2 suppression raise ("…was rejected on … Re-propose
      // only with metadata.new_evidence naming what changed"), which is a
      // legitimate, informative refusal. Verbatim.
      return jsonErr(insErr.message, 409);
    }
    if (!inserted) return jsonErr("merge card insert returned no row", 500);

    return jsonOk({
      ok: true,
      minted: true,
      approval_id: inserted.id,
      item_type: "graph_entity_merge",
      status: inserted.status,
      title,
      winner: { id: winner.id, name: winner.name },
      loser: { id: loser.id, name: loser.name },
      child_counts: childCounts,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
