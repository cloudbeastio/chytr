"use client";

import type { ExecDetail } from "@/lib/execution/types";
import {
  blockerKindWords,
  originInWords,
  startAuthorityInWords,
} from "@/lib/execution/nextActor";

function attemptRowLabel(row: Record<string, unknown>): string {
  const role = typeof row.role === "string" ? row.role : "step";
  const n = typeof row.n === "number" ? row.n : "";
  const status = typeof row.status === "string" ? row.status : "";
  const outcome = typeof row.outcome === "string" ? row.outcome : "";
  const runtime =
    row.runtime && typeof row.runtime === "object" && row.runtime !== null
      ? String((row.runtime as { label?: string }).label ?? "")
      : "";
  const parts = [`${role}${n !== "" ? ` ${n}` : ""}`];
  if (runtime) parts.push(runtime);
  if (status) parts.push(status);
  if (outcome) parts.push(outcome);
  return parts.join(" · ");
}

type Props = {
  detail: ExecDetail | null;
  loading?: boolean;
  error?: string | null;
};

export function TaskOverviewTab({ detail, loading, error }: Props) {
  if (loading) return <p className="task-desc">Loading overview…</p>;
  if (error) return <p className="error">{error}</p>;
  if (!detail) return <p className="task-desc">No execution summary.</p>;

  const scope =
    detail.scope_revisions.length > 0
      ? String(
          (detail.scope_revisions[detail.scope_revisions.length - 1] as { summary?: string })
            ?.summary ?? `Revision ${detail.scope_revision}`,
        )
      : `Revision ${detail.scope_revision}`;

  const attempts = detail.attempts.filter(
    (a): a is Record<string, unknown> => typeof a === "object" && a !== null,
  );

  return (
    <div className="tb-sect">
      <h4>Objective &amp; scope</h4>
      <p className="task-desc">{detail.title}</p>
      <p className="task-desc muted">{scope}</p>

      <h4>Origin &amp; start authority</h4>
      <p className="task-desc">{originInWords(detail.origin)}</p>
      <p className="task-desc">{startAuthorityInWords(detail.start_authority)}</p>

      {detail.blockers.length > 0 ? (
        <>
          <h4>Blockers</h4>
          <ul>
            {detail.blockers.map((b) => (
              <li key={`${b.kind}-${b.ref}`}>
                {blockerKindWords(b)} — {b.ref}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {attempts.length > 0 ? (
        <>
          <h4>Attempts</h4>
          <ul>
            {attempts.map((a, i) => (
              <li key={String(a.n ?? i)}>{attemptRowLabel(a)}</li>
            ))}
          </ul>
        </>
      ) : null}

      {detail.expected_steps.length > 0 ? (
        <>
          <h4>Expected next</h4>
          <ul>
            {detail.expected_steps.map((step) => (
              <li key={step}>
                <strong>{step}</strong> (expected)
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}