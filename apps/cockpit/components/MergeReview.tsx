"use client";

/**
 * Merge-proposal review surface — the side-by-side comparison + survivor
 * picker for `item_type: merge_proposal` approvals. Rendered by both
 * `ApprovalsList` (inline in the card, replacing the generic Approve button)
 * and `SwipeDetail` (a detail-stack section for the deck).
 *
 * Data: `GET /cockpit/api/approvals/:id/merge-context` (left = the NEW
 * record, right = the existing candidate resolved via search_entities).
 * Approve: `POST /cockpit/api/approvals/:id/merge-approve` with
 * { winner_id, loser_id, record_table } — the route re-resolves both sides
 * server-side and performs the single contract UPDATE (metadata.merge_decision
 * + on_approve=[{kind:"entity_merge"}] + status=approved); the DB trigger
 * executes the merge and its metadata.on_approve_result comes back in the
 * response for the inline result line below.
 *
 * Reject is NOT handled here — it flows through the host's existing reject
 * path unchanged (no merge_decision needed).
 */

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";
import { ApproveAnywayPrompt } from "@/components/ApprovalDepInfo";
import { depLabelWithReason } from "@/lib/approvalQueueView";
import type {
  MergeContext,
  MergeRecordTable,
  MergeSide,
} from "@/lib/api/mergeContext";
import type { Approval } from "@/lib/types";

type MergeContextResponse = MergeContext & { ok: boolean; approval: Approval };

type MergeApproveResponse = {
  ok: boolean;
  id: string;
  status: string;
  merge_result: unknown;
};

export type MergeReviewProps = {
  approval: Approval;
  /** Optional decision note (the host card's note field) sent with approve. */
  note?: string;
  /** Fired after a successful merge-approve — refresh the list/deck the same
   * way existing approvals do. */
  onResolved?: () => void;
};

function fmtValue(v: unknown): string {
  if (v == null || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.map(String).join(", ") : "—";
  if (typeof v === "string") {
    // Timestamps read better short.
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) {
      const d = new Date(v);
      if (!Number.isNaN(d.getTime())) return d.toLocaleDateString();
    }
    return v;
  }
  return String(v);
}

function differs(a: unknown, b: unknown): boolean {
  const fa = fmtValue(a);
  const fb = fmtValue(b);
  if (fa === "—" || fb === "—") return false; // one-sided blanks aren't conflicts
  return fa !== fb;
}

function sideLabel(side: MergeSide | null, fallback: string): string {
  return side?.name || side?.id?.slice(0, 8) || fallback;
}

function mergeResultLine(result: unknown): { ok: boolean; text: string } {
  if (result == null) {
    return {
      ok: true,
      text: "Approved — merge queued (no on_approve_result recorded yet).",
    };
  }
  if (typeof result === "object") {
    const wrapper = result as Record<string, unknown>;
    // on_approve_result is the dispatcher's audit envelope
    // { executed_at, results: [ { kind: "entity_merge", ok, error?, ... } ] } —
    // ok/error live INSIDE results[], not on the wrapper (validator finding,
    // 2026-07-28: reading the wrapper renders a failed merge as a success).
    const entries = Array.isArray(wrapper.results)
      ? (wrapper.results as Record<string, unknown>[])
      : null;
    const rec =
      entries?.find((r) => r.kind === "entity_merge") ?? entries?.[0] ?? wrapper;
    const err =
      (typeof rec.error === "string" && rec.error) ||
      (rec.ok === false && "merge reported failure") ||
      (typeof rec.status === "string" && /fail|error/i.test(rec.status) && rec.status) ||
      null;
    if (err) return { ok: false, text: `Merge error: ${err}` };
    return { ok: true, text: `Merge executed: ${JSON.stringify(rec)}` };
  }
  return { ok: true, text: `Merge executed: ${String(result)}` };
}

export function MergeReview({ approval, note, onResolved }: MergeReviewProps) {
  const [context, setContext] = useState<MergeContextResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [winner, setWinner] = useState<"left" | "right" | null>(null);
  const [approving, setApproving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // 409 `waiting` (T#######): explicit override prompt.
  const [waitPrompt, setWaitPrompt] = useState<{
    message: string;
    waitingOn: Array<{ label: string }>;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<MergeContextResponse>(
        `/cockpit/api/approvals/${encodeURIComponent(approval.id)}/merge-context`,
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

  async function approveMerge(approveAnyway = false) {
    if (!context?.left || !context.right || !context.record_table || !winner) return;
    const winnerSide = winner === "left" ? context.left : context.right;
    const loserSide = winner === "left" ? context.right : context.left;
    setApproving(true);
    setError(null);
    try {
      const res = await apiSend<MergeApproveResponse>(
        `/cockpit/api/approvals/${encodeURIComponent(approval.id)}/merge-approve`,
        "POST",
        {
          winner_id: winnerSide.id,
          loser_id: loserSide.id,
          record_table: context.record_table as MergeRecordTable,
          note: note?.trim() || undefined,
          ...(approveAnyway ? { approve_anyway: true } : {}),
        },
      );
      setWaitPrompt(null);
      setResult(mergeResultLine(res.merge_result));
      onResolved?.();
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 409 && e.waitingOn) {
        setWaitPrompt({
          message: e.message,
          waitingOn: e.waitingOn.map((w) => ({ label: depLabelWithReason(w) })),
        });
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setApproving(false);
    }
  }

  if (loading) {
    return <p className="task-desc">Loading merge context…</p>;
  }

  const left = context?.left ?? null;
  const right = context?.right ?? null;
  const degenerate = context?.degenerate ?? null;
  const similarity = context?.similarity ?? null;
  const decided = approval.status !== "pending" || result != null;

  return (
    <div className="merge-review">
      <style>{MERGE_STYLE}</style>

      {error ? <div className="error">{error}</div> : null}

      {waitPrompt ? (
        <ApproveAnywayPrompt
          title={approval.title || undefined}
          message={waitPrompt.message}
          waitingOn={waitPrompt.waitingOn}
          busy={approving}
          onApproveAnyway={() => void approveMerge(true)}
          onDismiss={() => setWaitPrompt(null)}
        />
      ) : null}

      <p className="task-desc merge-review-similarity">
        {context?.record_table ? (
          <span className="chip">{context.record_table}</span>
        ) : null}{" "}
        {similarity != null
          ? `Name similarity ${Math.round(similarity * 100)}%`
          : "Similarity unknown"}
        {context?.candidate?.canonical_name
          ? ` — candidate "${context.candidate.canonical_name}"`
          : ""}
      </p>

      {degenerate ? (
        <div className="merge-review-degenerate">
          Nothing to merge — {degenerate.message}
        </div>
      ) : null}

      {left || right ? (
        <div className="table-wrap">
          <table className="data-table merge-review-table">
            <thead>
              <tr>
                <th>Field</th>
                <th>New record{left?.name ? ` — ${left.name}` : ""}</th>
                <th>Existing record{right?.name ? ` — ${right.name}` : ""}</th>
              </tr>
            </thead>
            <tbody>
              {(context?.field_order ?? []).map(({ key, label }) => {
                const lv = left?.fields?.[key];
                const rv = right?.fields?.[key];
                const diff = differs(lv, rv);
                return (
                  <tr key={key}>
                    <td className="merge-review-label">{label}</td>
                    <td className={diff ? "merge-review-diff" : undefined}>
                      {fmtValue(lv)}
                    </td>
                    <td className={diff ? "merge-review-diff" : undefined}>
                      {fmtValue(rv)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {!degenerate && left && right && !decided ? (
        <>
          <div
            className="merge-review-picker"
            role="radiogroup"
            aria-label="Pick which record survives"
          >
            <label className={winner === "left" ? "merge-review-choice active" : "merge-review-choice"}>
              <input
                type="radio"
                name={`merge-winner-${approval.id}`}
                checked={winner === "left"}
                onChange={() => setWinner("left")}
                disabled={approving}
              />
              <span>
                Keep <strong>{sideLabel(left, "new record")}</strong> (new)
              </span>
            </label>
            <label className={winner === "right" ? "merge-review-choice active" : "merge-review-choice"}>
              <input
                type="radio"
                name={`merge-winner-${approval.id}`}
                checked={winner === "right"}
                onChange={() => setWinner("right")}
                disabled={approving}
              />
              <span>
                Keep <strong>{sideLabel(right, "existing record")}</strong> (existing)
              </span>
            </label>
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn btn-good"
              disabled={!winner || approving}
              title={winner ? "Approve and execute the merge" : "Pick a survivor first"}
              onClick={() => void approveMerge()}
            >
              {approving ? "Merging…" : "Approve merge"}
            </button>
          </div>
        </>
      ) : null}

      {result ? (
        <div className={result.ok ? "merge-review-result ok" : "merge-review-result bad"}>
          {result.text}
        </div>
      ) : null}
    </div>
  );
}

/** Scoped layout styles (same local-<style> pattern as SwipeDetail's
 * DETAIL_STYLE — this component doesn't own globals.css), using the app's CSS
 * custom properties so it matches the current theme. */
const MERGE_STYLE = `
.merge-review-similarity {
  margin-bottom: 0.5rem;
}
.merge-review-degenerate {
  border: 1px solid var(--line);
  border-left: 3px solid var(--warn);
  border-radius: var(--radius);
  padding: 0.6rem 0.75rem;
  margin-bottom: 0.65rem;
  color: var(--muted);
  font-size: 0.88rem;
}
.merge-review-table {
  margin-bottom: 0.65rem;
}
.merge-review-table td {
  vertical-align: top;
  word-break: break-word;
}
.merge-review-label {
  color: var(--muted);
  white-space: nowrap;
}
.merge-review-diff {
  background: var(--warn-dim);
  box-shadow: inset 3px 0 0 var(--warn);
}
.merge-review-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.65rem;
}
.merge-review-choice {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.45rem 0.7rem;
  cursor: pointer;
  font-size: 0.88rem;
}
.merge-review-choice.active {
  border-color: var(--accent);
  background: var(--accent-dim);
}
.merge-review-result {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0.6rem 0.75rem;
  margin-top: 0.65rem;
  font-size: 0.88rem;
}
.merge-review-result.ok {
  border-left: 3px solid var(--accent);
}
.merge-review-result.bad {
  border-left: 3px solid var(--crit);
}
`;
