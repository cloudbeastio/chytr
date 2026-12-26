"use client";

/**
 * Swipe deck — swipe-up / tap detail stack (P2).
 * See `(internal design doc)` §2, §7-P2.
 *
 * Progressive-disclosure sections for one approval card, in order:
 *   (a) full bulleted IRAC (reused `IracBlock`)
 *   (b) related-entity chips (reused `RelatedChips`, opens `EntityDrawer`)
 *   (c) a recent-activity/open-work timeline slice for those entities
 *       (reused `TimelineCardWork`, fetched from `/cockpit/api/deck/context`)
 *   (d) `user_copy` preview + copy-to-clipboard (mirrors ApprovalsList's pattern)
 *   (e) `external_url` "Open ↗" link
 *   (+) an Evidence section (wiki_source_path deep link + best-effort RQ/merge
 *       candidate preview from `item_snapshot`), per design doc §2 item 4.
 *   (+) "Ask about this card" — a card-scoped grounded Q&A chat (`CardChat`,
 *       wave 2, design doc §6.1 card-scoped subset), always the final section.
 *
 * Integration note: `EntityDrawerProvider` must be mounted by whatever page hosts
 * the swipe deck (`components/RelatedChips.tsx` calls `useEntityDrawerOptional()`,
 * which no-ops — not throws — if the provider isn't mounted, so this component is
 * safe to render standalone, but chip clicks won't open a drawer without it).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ApprovalConsequence } from "@/components/ApprovalConsequence";
import CardChat from "@/components/CardChat";
import { ApprovalAsk } from "@/components/goose/ApprovalAsk";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { CardRenderBoundary } from "@/components/CardRenderBoundary";
import { IracBlock, type Irac } from "@/components/Irac";
import { MergeReview } from "@/components/MergeReview";
import { PrLinkButton } from "@/components/PrLinkButton";
import { RelatedChips } from "@/components/RelatedChips";
import { TaskDuplicateNotice } from "@/components/TaskDuplicateNotice";
import { TaskSpec, TASK_SPEC_ITEM_TYPES } from "@/components/TaskSpec";
import { TimelineCardWork } from "@/components/TimelineCardWork";
import { apiGet } from "@/lib/api/client";
import { wikiUrl } from "@/lib/cbmainOps";
import { prLinkFromApproval } from "@/lib/prLink";
import type { RelatedWork } from "@/lib/relatedWork";
import type { Approval, RelatedChip } from "@/lib/types";

export type SwipeDetailProps = {
  approval: Approval;
  onClose: () => void;
  /**
   * Section-view instrumentation seam (P3 prerequisite, design doc §5
   * `deck_events.section_view`) — no-op by default. Fired once per section on a
   * visible→hidden transition (or on unmount while still visible) with the
   * accumulated dwell time in ms. This component only measures; the P3 drone wires
   * the actual `deck_events` sink behind this callback.
   */
  onSectionView?: (section: string, dwellMs: number) => void;
  /**
   * Fired when this detail surface itself resolved the approval (today: a
   * successful merge-approve from the merge_proposal review section) — the
   * host deck removes the card and refetches, same as a swiped verdict.
   */
  onResolved?: () => void;
  /** Dependency block (waiting-on info + "Approve anyway") for a waiting card. */
  depSlot?: React.ReactNode;
};

type DeckContextResponse = {
  ok: boolean;
  related: RelatedChip[];
  timeline: RelatedWork;
};

/** Local mirror of ApprovalsList's `approvalIrac` — kept local (not exported from
 * `./Irac`) per the extraction's "minimal diff, no behavior change" scope; this is
 * the only additional line the swipe deck needs. */
function approvalIracLocal(a: Approval): Irac | null {
  const raw = a.metadata?.irac;
  if (!raw || typeof raw !== "object") return null;
  const irac = raw as Irac;
  return irac.issue || irac.conclusion ? irac : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** Best-effort preview of Stage-2 / merge-proposal ranked candidates carried in
 * `item_snapshot` (shape varies by producer — this is deliberately loose). */
function EvidenceCandidates({ snapshot }: { snapshot: Record<string, unknown> }) {
  const raw =
    (Array.isArray(snapshot.candidates) && snapshot.candidates) ||
    (Array.isArray(snapshot.matches) && snapshot.matches) ||
    (Array.isArray(snapshot.ranked_candidates) && snapshot.ranked_candidates) ||
    null;
  if (!raw || !raw.length) return null;
  return (
    <ul className="task-desc" style={{ margin: 0, paddingLeft: "1.1rem" }}>
      {raw.slice(0, 5).map((c, i) => {
        const rec = asRecord(c) || {};
        const name =
          (rec.name as string) ||
          (rec.canonical_name as string) ||
          (rec.candidate_canonical_name as string) ||
          `candidate ${i + 1}`;
        const score = rec.score ?? rec.confidence;
        return (
          <li key={i}>
            {name}
            {score != null ? ` — ${score}` : ""}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Section wrapper: renders a heading + children, and (best-effort) reports
 * visible-dwell time via IntersectionObserver to `onSectionView`. No-op when
 * `onSectionView` isn't supplied or `IntersectionObserver` isn't available (SSR /
 * old browsers) — this is purely an instrumentation seam, never load-bearing for
 * rendering the section itself.
 */
function DetailSection({
  id,
  title,
  onSectionView,
  children,
}: {
  id: string;
  title: string;
  onSectionView?: (section: string, dwellMs: number) => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const shownAtRef = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const report = () => {
      if (shownAtRef.current == null) return;
      const dwellMs = Date.now() - shownAtRef.current;
      shownAtRef.current = null;
      onSectionView?.(id, dwellMs);
    };
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          shownAtRef.current = Date.now();
        } else {
          report();
        }
      },
      { threshold: 0.4 },
    );
    obs.observe(el);
    return () => {
      report();
      obs.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    <section
      ref={ref as React.RefObject<HTMLElement>}
      className="swipe-detail-section"
      data-section={id}
    >
      <h3 className="swipe-detail-heading">{title}</h3>
      {children}
    </section>
  );
}

export default function SwipeDetail({
  approval,
  onClose,
  onSectionView,
  onResolved,
  depSlot,
}: SwipeDetailProps) {
  const [context, setContext] = useState<DeckContextResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // T####### §7.7: with the New UI on, the "Ask about this card" section is
  // the Goose Ask panel; with it off, CardChat (unchanged).
  const gooseOn = !!useGooseOptional()?.enabled;
  const [gooseTalking, setGooseTalking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<DeckContextResponse>(
        `/cockpit/api/deck/context?approval_id=${encodeURIComponent(approval.id)}`,
      );
      setContext(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [approval.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function copyUserCopy() {
    if (!approval.user_copy) return;
    try {
      await navigator.clipboard.writeText(approval.user_copy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard denied (http/permissions) — the select-on-focus textarea below
      // remains the fallback, same pattern as ApprovalsList.copyText.
      setCopied(false);
    }
  }

  const irac = approvalIracLocal(approval);
  const related = context?.related ?? approval.related ?? [];
  const timeline = context?.timeline ?? null;
  const evidenceCandidates =
    (approval.item_type === "wiki_stage2_flag" || approval.item_type === "merge_proposal") &&
    asRecord(approval.item_snapshot);
  const sourceHref = wikiUrl(approval.wiki_source_path);
  const prLink = prLinkFromApproval(approval);

  return (
    <div
      className="swipe-detail"
      role="dialog"
      aria-modal="true"
      aria-label={`Detail: ${approval.title || approval.item_type}`}
    >
      <style>{DETAIL_STYLE}</style>
      <div className="swipe-detail-head">
        <h2>{approval.title || approval.item_type}</h2>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <div className="swipe-detail-body">
        {depSlot}
        <ApprovalConsequence approval={approval} />
        {approval.item_type === "merge_proposal" ? (
          <DetailSection id="merge" title="Merge review" onSectionView={onSectionView}>
            {/* Side-by-side comparison + survivor picker — the ONLY approve
                path for a merge proposal (the deck's plain swipe-approve is
                redirected here by SwipeDeck.commitVerdict). */}
            <MergeReview approval={approval} onResolved={onResolved} />
          </DetailSection>
        ) : null}

        {TASK_SPEC_ITEM_TYPES.has(approval.item_type) ? (
          // Full task description behind the linked approval, so the operator can read
          // (and, while backlog, edit) the real handoff instead of the short
          // summary. Not wrapped in a DetailSection — TaskSpec renders its
          // own collapsed disclosure and renders nothing at all when the
          // approval fronts no task, so a static section header here would
          // show an empty section on every card that has none.
          <TaskSpec approval={approval} onResolved={onResolved} />
        ) : null}

        <TaskDuplicateNotice approval={approval} />

        {prLink ? (
          // Ahead of the reasoning: on a PR card the diff is the evidence, so
          // the link is the first thing the detail stack offers. Opening it is
          // all this does — approving here never merges the PR.
          <DetailSection id="pull_request" title="Pull request" onSectionView={onSectionView}>
            <p className="task-desc mono" style={{ marginBottom: "0.5rem" }}>
              {prLink.label}
              {typeof approval.metadata?.branch === "string"
                ? ` · ${approval.metadata.branch}`
                : ""}
            </p>
            {typeof approval.metadata?.checks === "string" ? (
              <p className="task-desc">Checks: {approval.metadata.checks}</p>
            ) : null}
            <PrLinkButton approval={approval} />
          </DetailSection>
        ) : null}

        <DetailSection id="irac" title="Reasoning" onSectionView={onSectionView}>
          {irac ? (
            <CardRenderBoundary>
              <IracBlock irac={irac} />
            </CardRenderBoundary>
          ) : (
            <p className="task-desc">{approval.summary || "No summary."}</p>
          )}
        </DetailSection>

        <DetailSection id="related" title="Related entities" onSectionView={onSectionView}>
          {related.length ? (
            <RelatedChips related={related} />
          ) : (
            <p className="task-desc">No related entities.</p>
          )}
        </DetailSection>

        <DetailSection id="timeline" title="Recent activity" onSectionView={onSectionView}>
          {loading ? (
            <p className="task-desc">Loading…</p>
          ) : timeline ? (
            <TimelineCardWork
              work={timeline}
              onAddTask={() => {}}
              onAddComment={() => {}}
              onChanged={() => void load()}
            />
          ) : (
            <p className="task-desc">No recent activity.</p>
          )}
        </DetailSection>

        {approval.user_copy ? (
          <DetailSection id="user_copy" title="Draft text" onSectionView={onSectionView}>
            <div className="swipe-detail-copy">
              <textarea
                readOnly
                rows={4}
                value={approval.user_copy}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Text to copy"
              />
              <button type="button" className="btn" onClick={() => void copyUserCopy()}>
                {copied ? "Copied ✓" : "Copy text"}
              </button>
            </div>
          </DetailSection>
        ) : null}

        {sourceHref || evidenceCandidates ? (
          <DetailSection id="evidence" title="Evidence" onSectionView={onSectionView}>
            {sourceHref ? (
              <p className="task-desc">
                <a href={sourceHref} target="_blank" rel="noreferrer">
                  {approval.wiki_source_path} ↗
                </a>
              </p>
            ) : null}
            {evidenceCandidates ? (
              <EvidenceCandidates snapshot={evidenceCandidates} />
            ) : null}
          </DetailSection>
        ) : null}

        {approval.external_url ? (
          <DetailSection id="external_url" title="External link" onSectionView={onSectionView}>
            <a
              className="btn"
              href={approval.external_url}
              target="_blank"
              rel="noreferrer"
            >
              Open ↗
            </a>
          </DetailSection>
        ) : null}

        <DetailSection id="chat" title="Ask about this card" onSectionView={onSectionView}>
          {gooseOn ? (
            // T####### §7.7 — New UI: the Goose Ask panel (read-only, saved to
            // Main). New UI off keeps CardChat exactly as before.
            <ApprovalAsk
              approval={{
                id: approval.id,
                item_type: approval.item_type,
                title: approval.title || approval.item_type,
              }}
              open
              onToggle={() => {}}
              talking={gooseTalking}
              onTalkToggle={() => setGooseTalking((v) => !v)}
            />
          ) : (
            <CardChat approval={approval} />
          )}
        </DetailSection>
      </div>
    </div>
  );
}

/**
 * Self-contained layout styles, scoped to `swipe-detail-*` classnames.
 *
 * This drone does NOT own `app/globals.css` (Drone A does) — see the file-ownership
 * split in the build spec — so layout is shipped as a local `<style>` block instead
 * of a globals.css addition, using the app's existing CSS custom properties
 * (`--bg1`, `--ink`, `--line`, `--muted`, `--radius`) so it matches the current
 * theme without hard-coding colors. If Drone A (or a follow-up) wants these rules
 * centralized in globals.css instead, the selectors below can move verbatim.
 */
const DETAIL_STYLE = `
.swipe-detail {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  flex-direction: column;
  background: var(--bg1);
  color: var(--ink);
  overflow: hidden;
}
@media (min-width: 640px) {
  .swipe-detail {
    inset: 0 0 0 auto;
    left: auto;
    width: min(30rem, 100vw);
    border-left: 1px solid var(--line);
    box-shadow: -12px 0 40px rgba(0, 0, 0, 0.35);
  }
}
.swipe-detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 1rem 1.1rem 0.65rem;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}
.swipe-detail-head h2 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 650;
}
.swipe-detail-body {
  flex: 1;
  overflow-y: auto;
  padding: 0.9rem 1.1rem 2rem;
}
.swipe-detail-section {
  margin-bottom: 1.15rem;
}
.swipe-detail-heading {
  margin: 0 0 0.5rem;
  font-size: 0.78rem;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.swipe-detail-copy {
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
}
.swipe-detail-copy textarea {
  flex: 1;
  margin-bottom: 0;
}
`;
