"use client";

import { useState } from "react";
import { apiSend } from "@/lib/api/client";
import type { ProjectCullState } from "@/lib/projectCleanup";
import {
  PROJECT_CLOSE_OUT_STATUSES,
  type ProjectCloseOutStatus,
} from "@/lib/projects";

/**
 * Close-out panel — 2026-08-09, task dce44e94 (the operator: *"I really need the project
 * field updates so I can close out and merge projects correctly"*).
 *
 * Closing a project is two fields — a terminal `status` and an `end_date` — and
 * both were already reachable from the edit form. So why a panel:
 *
 *  - **They have to move together.** A terminal status with no end date is the
 *    half-closed row that makes "what finished, and when?" unanswerable, and
 *    `end_date` is what every downstream report buckets on. The route refuses
 *    the pair when it is incoherent; this panel is what stops the operator meeting that
 *    refusal by construction, by defaulting the date and sending both.
 *  - **`completed` and `cancelled` are not interchangeable**, and a dropdown of
 *    four values next to seven other fields does not say so. One asserts the
 *    work was delivered; the other asserts it stopped and will not be. Each
 *    option is labelled with what it claims.
 *
 * What this panel does NOT do, deliberately:
 *  - It never deletes, merges or archives — that is `ProjectCleanupPanel`, and
 *    a projects merge is irreversible and approval-gated. Close-out is an
 *    ordinary, fully reversible field write.
 *  - It refuses to act on a SOFT-DELETED project. `project_delete` writes
 *    `status = 'cancelled'` too, so a cull and a real cancellation are
 *    indistinguishable on the column alone — the open `project_delete_log` row
 *    is the difference. Closing out a culled row would overwrite the cull's own
 *    status and quietly break Undo, so the panel points at Undo instead (D24).
 *  - It never re-opens. Moving a closed project back to `active` is a real
 *    decision with no default date to offer, so it stays in the edit form where
 *    it reads as the deliberate act it is.
 */
export function ProjectCloseOutPanel({
  projectId,
  status,
  endDate,
  startDate,
  cull,
  onChanged,
  embedded = false,
}: {
  projectId: string;
  status: string | null;
  endDate: string | null;
  startDate: string | null;
  cull: ProjectCullState;
  onChanged: () => void;
  /** When true, omit the outer section/h3 — the parent tab strip owns the label. */
  embedded?: boolean;
}) {
  const closed = PROJECT_CLOSE_OUT_STATUSES.some((s) => s.value === status);
  const today = new Date().toISOString().slice(0, 10);

  const [outcome, setOutcome] = useState<ProjectCloseOutStatus>("completed");
  const [date, setDate] = useState<string>((endDate ?? today).slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function close() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      // Both fields in ONE request. Sending them separately would let a
      // rejected end_date leave a terminal status behind — the exact
      // half-closed row the coherence check exists to prevent.
      const res = await apiSend<{
        updated: string[];
        failed?: { field: string; error: string }[];
      }>(`/cockpit/api/projects/${projectId}`, "PATCH", {
        status: outcome,
        end_date: date,
      });
      if (res.failed?.length) {
        setError(
          res.failed.map((f) => `${f.field}: ${f.error}`).join("; ") +
            (res.updated?.length ? ` (applied: ${res.updated.join(", ")})` : ""),
        );
      } else {
        setDone(`Closed as ${outcome}, ended ${date}.`);
      }
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <>
      {cull ? (
        <p className="task-desc">
          This project is soft-deleted (culled{" "}
          {new Date(cull.deleted_at).toLocaleDateString()}
          {cull.prior_status ? `, was ${cull.prior_status}` : ""}). Close-out is
          disabled: <code>project_delete</code> already set{" "}
          <code>cancelled</code>, and writing over it would break Undo. Restore
          it from the Cleanup tab first, then close it out for real.
        </p>
      ) : closed ? (
        <p className="task-desc">
          Already closed — <strong>{status}</strong>
          {endDate ? ` on ${endDate}` : ", with no end date recorded"}. Re-opening
          is a status change in Edit, not a button here.
        </p>
      ) : (
        <>
          {error ? <div className="error">{error}</div> : null}
          {done ? <p className="task-desc">{done}</p> : null}

          <label className="field">
            <span>Outcome</span>
            <select
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as ProjectCloseOutStatus)}
            >
              {PROJECT_CLOSE_OUT_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>End date</span>
            <input
              type="date"
              value={date}
              min={startDate ? startDate.slice(0, 10) : undefined}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>

          {startDate && date && date < startDate.slice(0, 10) ? (
            <p className="binding-bad">
              ⛔ The end date is before the start date ({startDate.slice(0, 10)}).
              The route will refuse this.
            </p>
          ) : null}

          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !date}
            onClick={() => void close()}
          >
            {busy ? "Closing…" : "Close project"}
          </button>

          <p className="task-desc drawer-footnote">
            Writes <code>status</code> and <code>end_date</code> together through{" "}
            <code>apply_field_write</code>, so both carry your name in the
            field&apos;s provenance and both land in its audit history — a plain
            table update would leave the provenance naming whichever agent last
            touched the column. Reversible: this is a field write, not the
            irreversible merge or the cull in the Cleanup tab.
          </p>
        </>
      )}
    </>
  );

  if (embedded) return <div className="project-tab-panel">{body}</div>;
  return (
    <section className="drawer-section">
      <h3>Close out</h3>
      {body}
    </section>
  );
}
