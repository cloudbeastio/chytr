"use client";

import { useEffect, useState } from "react";
import { TimelineCardWork } from "@/components/TimelineCardWork";
import { apiGet } from "@/lib/api/client";
import type { RelatedWork } from "@/lib/relatedWork";

/**
 * Recent activity for one approval (the same `/cockpit/api/deck/context` read
 * the deck detail stack uses). Lazy: mounted only when its evidence section is
 * expanded, so browsing the queue never fans out one request per card.
 */
export function ApprovalActivity({ approvalId }: { approvalId: string }) {
  const [work, setWork] = useState<RelatedWork | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    // Mounted per approval (the detail pane is keyed by id), so the initial
    // "loading" state covers the first read; a refresh keeps the old view.
    let cancelled = false;
    apiGet<{ ok: boolean; timeline: RelatedWork }>(
      `/cockpit/api/deck/context?approval_id=${encodeURIComponent(approvalId)}`,
    )
      .then((res) => {
        if (cancelled) return;
        setWork(res.timeline ?? null);
        setState("ready");
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [approvalId, nonce]);

  if (state === "loading") return <p className="task-desc muted">Loading…</p>;
  if (state === "error") return <p className="task-desc error-inline">{error}</p>;
  if (!work) return <p className="task-desc muted">No recent activity.</p>;
  return (
    <TimelineCardWork
      work={work}
      onAddTask={() => {}}
      onAddComment={() => {}}
      onChanged={() => setNonce((n) => n + 1)}
    />
  );
}
