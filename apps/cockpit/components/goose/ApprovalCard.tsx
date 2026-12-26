"use client";

// Approvals in Main (T####### item 20, design §7.6): the five most relevant
// pending approvals, "+ N more" to see the rest. Acting goes through the
// shared ApprovalActionRow, the same routes as the Approvals page. There is
// no approval logic in this file.

import { useState } from "react";
import { ApprovalActionRow } from "@/components/approvals/ApprovalActionRow";
import { canOpenEntityTable, useEntityDrawerOptional } from "@/components/EntityDrawer";
import { fetchApprovals } from "@/lib/goose/client";
import type { GooseApprovalCard, GooseContextRef } from "@/lib/goose/contracts";

const TOP = 5;

/** The action row needs `metadata` to offer one Approve per option on a
 * question card. The card contract does not carry it; use it when the server
 * includes it. */
function metadataOf(card: GooseApprovalCard): Record<string, unknown> | undefined {
  const m = (card as { metadata?: unknown }).metadata;
  return typeof m === "object" && m !== null && !Array.isArray(m)
    ? (m as Record<string, unknown>)
    : undefined;
}

export function ApprovalCard(props: {
  card: GooseApprovalCard;
  onDone(approvalId: string, status: string): void;
}) {
  const { card } = props;
  const drawer = useEntityDrawerOptional();
  return (
    <div className="goose-card goose-card-approval">
      <div className="goose-card-kicker">Approval · {card.item_type.replace(/_/g, " ")}</div>
      {drawer && canOpenEntityTable("approvals") ? (
        <button
          type="button"
          className="goose-card-title goose-card-title-link"
          onClick={() => drawer.openEntity("approvals", card.approval_id)}
        >
          {card.title}
        </button>
      ) : (
        <div className="goose-card-title">{card.title}</div>
      )}
      {card.summary ? <div className="goose-card-body">{card.summary}</div> : null}
      <ApprovalActionRow
        approval={{
          id: card.approval_id,
          item_type: card.item_type,
          status: "pending",
          metadata: metadataOf(card),
        }}
        compact
        onDone={(status) => props.onDone(card.approval_id, status)}
      />
    </div>
  );
}

export function ApprovalCards(props: {
  context: GooseContextRef;
  top: GooseApprovalCard[];
  moreCount: number;
  onDone(approvalId: string, status: string): void;
}) {
  const [extra, setExtra] = useState<GooseApprovalCard[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const top = props.top.slice(0, TOP);
  const topIds = new Set(top.map((c) => c.approval_id));
  const rest = extra.filter((c) => !topIds.has(c.approval_id));
  const remaining = exhausted ? 0 : Math.max(0, props.moreCount - rest.length);

  if (top.length === 0 && rest.length === 0 && remaining === 0) return null;

  async function more() {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchApprovals(props.context, TOP + extra.length);
      if (rows.length === 0) setExhausted(true);
      setExtra((prev) => {
        const have = new Set(prev.map((c) => c.approval_id));
        return [...prev, ...rows.filter((c) => !have.has(c.approval_id))];
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  function done(id: string, status: string) {
    setExtra((prev) => prev.filter((c) => c.approval_id !== id));
    props.onDone(id, status);
  }

  return (
    <div className="goose-approvals">
      <div className="goose-sheet-label">Approvals</div>
      {[...top, ...rest].map((card) => (
        <ApprovalCard key={card.approval_id} card={card} onDone={done} />
      ))}
      {remaining > 0 ? (
        <button
          type="button"
          className="goose-btn goose-more"
          disabled={loading}
          onClick={() => void more()}
        >
          {loading ? "Loading…" : `+ ${remaining} more`}
        </button>
      ) : null}
      {error ? (
        <div className="goose-bar-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
