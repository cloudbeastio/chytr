"use client";

// Shared Approve / Reject / Backlog row (T####### W0). Same routes as ApprovalsList,
// through lib/approvalVerdict.ts. Used where a card stands alone (Goose Main).

import { useState } from "react";
import type { ApprovalActionRowProps } from "@/lib/goose/contracts";
import { sendApprovalVerdict } from "@/lib/approvalVerdict";
import { isOptionQuestion, approvalOptions } from "@/lib/approvalOptions";
import { ApprovalOptionButtons } from "@/components/ApprovalOptionButtons";
import { ApiRequestError } from "@/lib/api/client";

export function ApprovalActionRow(props: ApprovalActionRowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry409, setRetry409] = useState<{ id: string; option?: string } | null>(null);

  if (props.approval.status !== "pending") return null;

  const row = props.approval;
  const optionSource = props.approval as Parameters<typeof isOptionQuestion>[0];

  async function verdict(
    id: string,
    status: "approved" | "rejected",
    opts?: { cancelTask?: boolean; backlog?: boolean; approveAnyway?: boolean },
    option?: string,
  ) {
    setBusy(true);
    setError(null);
    setRetry409(null);
    try {
      await sendApprovalVerdict({
        id,
        itemType: props.approval.item_type,
        status,
        opts,
        option,
      });
      props.onDone?.(
        status === "approved" ? "approved" : opts?.backlog ? "backlog" : "rejected",
      );
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 409 && e.waitingOn) {
        setError(e.message);
        setRetry409({ id, option });
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  const className = props.compact ? "actions actions-compact" : "actions";

  return (
    <div className={className}>
      {isOptionQuestion(optionSource) ? (
        // T#######: one Approve per option on an a-b-c question card.
        <ApprovalOptionButtons
          options={approvalOptions(optionSource) ?? []}
          disabled={busy}
          onPick={(option) => void verdict(row.id, "approved", undefined, option)}
        />
      ) : row.item_type !== "merge_proposal" ? (
        <button
          type="button"
          className="btn btn-good"
          disabled={busy}
          onClick={() => void verdict(row.id, "approved")}
        >
          Approve
        </button>
      ) : null}
      {row.item_type === "task_promote" ? (
        // T#######: task_promote's Reject cancels the linked
        // task (it will not be worked).
        <button
          type="button"
          className="btn btn-bad"
          disabled={busy}
          title="Cancel the linked task — it will not be worked"
          onClick={() => void verdict(row.id, "rejected", { cancelTask: true })}
        >
          Reject (cancel task)
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-bad"
          disabled={busy}
          onClick={() => void verdict(row.id, "rejected")}
        >
          Reject
        </button>
      )}
      {/* T#######: Backlog on every card — dismisses the card
          only; the linked task/entity is left untouched. */}
      <button
        type="button"
        className="btn"
        disabled={busy}
        title="Dismiss this card only — nothing else is changed"
        onClick={() => void verdict(row.id, "rejected", { backlog: true })}
      >
        Backlog
      </button>
      {props.trailing}
      {error && (
        <p className="muted" role="alert">
          {error}
          {retry409 && (
            <button
              type="button"
              className="btn btn-good"
              disabled={busy}
              onClick={() =>
                void verdict(retry409.id, "approved", { approveAnyway: true }, retry409.option)
              }
            >
              Approve anyway
            </button>
          )}
        </p>
      )}
    </div>
  );
}
