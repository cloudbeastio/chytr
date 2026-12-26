/**
 * Swipe-deck detail-stack context bundle (P2 — see
 * `(internal design doc)` §2, §7-P2).
 *
 * Thin server-side aggregator for `GET /cockpit/api/deck/context` — reuses the
 * SAME queries the list UI already runs (`enrichApprovalRelated`, `loadRelatedWork`)
 * rather than inventing new ones, and applies the LD/CB domain-wall filter to the
 * resolved related-entity chips before building the timeline slice.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { enrichApprovalRelated } from "@/lib/approvalRelated";
import { ACCOUNT_DOMAIN, normDomain, type Domain } from "@/lib/domain";
import { loadRelatedWork, type RelatedWork } from "@/lib/relatedWork";
import type { Approval, RelatedChip } from "@/lib/types";

type Sb = SupabaseClient;

/** Timeline items are capped so the context payload stays lean (design doc §7-P2:
 * "keep the payload lean, ≤20 timeline items"). */
const MAX_TIMELINE_ACTIVITIES = 20;

/** Entity chip types `loadRelatedWork` can actually resolve open work/activity for
 * (mirrors `RELATED_ACTIVITY_LINK` in `lib/cbmainOps.ts` + `task_links`/`comment_links`
 * link types). Non-entity chips (brief/meeting/source/x_post/post) are excluded from
 * the timeline fetch — they ARE the source, not a container of further activity. */
const TIMELINE_REF_TYPES = new Set([
  "account",
  "contact",
  "deal",
  "project",
  "campaign",
  "territory",
]);

// --- LD/CB domain-wall resolver -------------------------------------------------
//
// Mirrors `scripts/lib/cockpit-domain.mjs` `mapEntityDomain` — NOT imported from
// there (that file is Node/wiki-sync-side, not part of the Next app's build) and
// NOT added to `apps/cockpit/lib/domain.ts` (out of this drone's file-ownership
// scope; that file already exports `ACCOUNT_DOMAIN`/`normDomain`, reused as-is
// below). Keep this in sync with the sync-side resolver if `ACCOUNT_DOMAIN` or the
// LD/CB name-heuristic regexes change there.
const LD_RE =
  /examplepartner|informatica|mulesoft|data360|cdgc|\bcdq\b|salesforce-data/i;
const CB_RE = /acme|globex|initech|umbrella|chytr|\btkc\b/i;

function slugOf(ref: string | null | undefined): string {
  if (!ref) return "";
  return String(ref)
    .split("/")
    .pop()!
    .replace(/\.md$/i, "")
    .trim()
    .toLowerCase();
}

/** Map an account chip's name/wiki_path/id to a wall side, or null if it carries
 * no LD/CB signal (unresolved → the caller allows it through, same as `wallAllows`
 * semantics for an unknown candidate). */
function mapAccountChipDomain(chip: RelatedChip): Domain | null {
  for (const candidate of [chip.name, chip.wiki_path, chip.id]) {
    const slug = slugOf(candidate);
    if (!slug) continue;
    if (ACCOUNT_DOMAIN[slug]) return ACCOUNT_DOMAIN[slug];
    const text = slug.replace(/[-_]+/g, " ");
    if (/\bsalesforce\b/.test(text) && !LD_RE.test(text)) return "shared";
    if (LD_RE.test(text)) return "LD";
    if (CB_RE.test(text)) return "CB";
  }
  return null;
}

/**
 * Domain-wall filter applied to an approval's resolved related-entity chips.
 *
 * What this filters (documented precisely, per the build spec):
 * - Only `type === "account"` chips are evaluated — contacts/deals/projects/
 *   campaigns pass through unfiltered because `RelatedChip` carries no resolved
 *   domain for those types (a contact's LD/CB side is a `domain` field on the
 *   contact record itself, per `(internal agent config)` — fetching it here would
 *   be a new query beyond this route's reuse-only scope; see the report's
 *   Integration TODOs).
 * - An account chip whose resolved side is `shared` (or unresolved) ALWAYS passes
 *   — a shared account (Salesforce) is fine to link from either side of the wall
 *   per `(internal agent config)` "Cockpit domain wall"; only its cross-domain
 *   SIBLINGS get dropped, and this route doesn't walk siblings beyond what
 *   `enrichApprovalRelated` already resolved onto the card.
 * - An account chip whose resolved side is the OPPOSITE concrete side from the
 *   card's `metadata.domain` is dropped.
 * - If the card itself carries no resolvable domain, nothing is filtered (an
 *   unknown host allows all, same as `wallAllows` in `lib/domain.ts`).
 */
function filterRelatedByDomainWall(
  chips: RelatedChip[],
  cardDomain: Domain | null,
): RelatedChip[] {
  if (!cardDomain) return chips;
  return chips.filter((chip) => {
    if (chip.type !== "account") return true;
    const side = mapAccountChipDomain(chip);
    if (!side || side === "shared") return true;
    return side === cardDomain;
  });
}

function approvalCardDomain(approval: Approval): Domain | null {
  const meta = approval.metadata;
  const raw =
    meta && typeof meta === "object" ? (meta as Record<string, unknown>).domain : null;
  return normDomain(raw);
}

export type DeckContext = {
  /** Domain-wall-filtered related-entity chips (superset already resolved by
   * `enrichApprovalRelated`, same shape the list UI's `RelatedChips` renders). */
  related: RelatedChip[];
  /** Merged, deduped, recency-sorted RelatedWork snapshot across the (post-filter)
   * related entities — tasks/comments/approvals from `loadRelatedWork`, activities
   * capped to `MAX_TIMELINE_ACTIVITIES`. Shaped to drop straight into
   * `<TimelineCardWork work={timeline} .../>`. */
  timeline: RelatedWork;
};

/** Build the swipe-up detail stack's context bundle for one approval. Reuses
 * `enrichApprovalRelated` (same related-chip resolution the list UI already runs)
 * and `loadRelatedWork` (same open-work/activity lookup `getTimeline`/
 * `/cockpit/api/related-work` already use) — no new queries invented. */
export async function buildDeckContext(
  sb: Sb,
  approval: Approval,
): Promise<DeckContext> {
  const [enriched] = await enrichApprovalRelated(sb, [approval]);
  const allRelated = enriched?.related || [];

  const cardDomain = approvalCardDomain(approval);
  const related = filterRelatedByDomainWall(allRelated, cardDomain);

  const refs = related
    .filter(
      (c): c is RelatedChip & { id: string; type: string } =>
        Boolean(c.id) && Boolean(c.type) && TIMELINE_REF_TYPES.has(String(c.type)),
    )
    .map((c) => ({ type: c.type, id: c.id }));

  const workMap = refs.length
    ? await loadRelatedWork(sb, refs)
    : new Map<string, RelatedWork>();

  const merged: RelatedWork = { tasks: [], comments: [], approvals: [], activities: [] };
  const seenTask = new Set<string>();
  const seenComment = new Set<string>();
  const seenApproval = new Set<string>();
  const seenActivity = new Set<string>();

  for (const work of workMap.values()) {
    for (const t of work.tasks) {
      if (seenTask.has(t.id)) continue;
      seenTask.add(t.id);
      merged.tasks.push(t);
    }
    for (const c of work.comments) {
      if (seenComment.has(c.id)) continue;
      seenComment.add(c.id);
      merged.comments.push(c);
    }
    for (const a of work.approvals) {
      // Never show the card as related work on its own detail stack.
      if (a.id === approval.id || seenApproval.has(a.id)) continue;
      seenApproval.add(a.id);
      merged.approvals.push(a);
    }
    for (const act of work.activities || []) {
      if (seenActivity.has(act.id)) continue;
      seenActivity.add(act.id);
      merged.activities!.push(act);
    }
  }

  merged.activities = (merged.activities || [])
    .sort((a, b) => {
      const ta = a.occurred_at ? Date.parse(a.occurred_at) : 0;
      const tb = b.occurred_at ? Date.parse(b.occurred_at) : 0;
      return tb - ta;
    })
    .slice(0, MAX_TIMELINE_ACTIVITIES);

  return { related, timeline: merged };
}
