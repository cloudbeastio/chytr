"use client";

import { approvalLinksWorkItems, openTaskWorkItems } from "@/lib/taskFocus";
import { useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { apiSend } from "@/lib/api/client";
import { userLabel } from "@/lib/actorLabel";
import type { DeskApproval } from "@/lib/approvalsByDesk";
import { approvalOptions, isOptionQuestion, optionDecisionNote } from "@/lib/approvalOptions";
import { ApprovalOptionButtons, QuestionOriginLine } from "@/components/ApprovalOptionButtons";

/**
 * Approval rows shared by the dashboard, desk view and task drawer
 * (T#######). Pending rows get inline Approve / Reject; the verdict routes
 * mirror ApprovalsList so the merge gate and reject-cancel side effects are
 * never bypassed.
 */

export function fmtWhen(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function DeskApprovalRows({
  rows,
  empty,
  showTask = true,
  showDesk = false,
  onChanged,
}: {
  rows: DeskApproval[];
  empty: string;
  showTask?: boolean;
  showDesk?: boolean;
  onChanged: () => void;
}) {
  const drawer = useEntityDrawerOptional();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function verdict(row: DeskApproval, status: "approved" | "rejected", option?: string) {
    setBusy(row.id);
    setError(null);
    try {
      if (status === "approved" && row.item_type === "task_close_ack") {
        await apiSend(`/cockpit/api/approvals/${row.id}/close-approve`, "POST", {});
      } else if (status === "rejected" && row.item_type === "task_promote") {
        await apiSend(`/cockpit/api/approvals/${row.id}/reject-cancel`, "POST", {});
      } else {
        // T#######: an option pick is recorded as `selected: <option>`.
        await apiSend(
          `/cockpit/api/approvals/${row.id}`,
          "PATCH",
          status === "approved" && option
            ? { status, note: optionDecisionNote(option) }
            : { status },
        );
      }
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!rows.length) return <p className="muted dash-empty">{empty}</p>;
  return (
    <>
      {error ? <p className="binding-bad">{error}</p> : null}
      <ul className="dash-drill">
        {rows.map((r) => {
          const pending = r.status === "pending";
          return (
            <li key={r.id} data-testid="desk-approval-row">
              <div>
                {/* T####### §2/§4.1 — the approval title was plain text here,
                    on the dashboard, the desk view AND the task drawer, so the
                    card itself was unreachable from the row that named it. */}
                <span className="dash-drill-primary">
                  <EntityRef
                    table="approvals"
                    id={r.id}
                    label={r.title || r.item_type}
                    noGlyph
                  />
                </span>{" "}
                <span className="muted dash-drill-secondary">
                  {r.item_type} · {r.status} · {fmtWhen(r.created_at)}
                </span>
              </div>
              {!pending ? (
                <div className="muted dash-drill-secondary">
                  {r.status}
                  {/* `approvals.decided_by` is TEXT: a user uuid for a human
                      verdict, a named agent/service identity otherwise
                      ((earlier migration)). An
                      8-char slice read as a raw uuid either way; `userLabel`
                      is the repo's existing resolver for exactly this field
                      class — the operator's uuid reads "the operator", a free-text actor reads
                      as itself. It is NOT linked: `decided_by_kind` is not on
                      this payload, so runtime-vs-user cannot be told apart
                      here, and a link to the wrong drawer is a worse dead end
                      than a name. */}
                  {r.decided_by ? ` by ${userLabel(r.decided_by)}` : ""} ·{" "}
                  {fmtWhen(r.decided_at)}
                </div>
              ) : null}
              {r.item_type === "cockpit_question" ? <QuestionOriginLine approval={r} /> : null}
              {showDesk && r.desk_name ? (
                <div className="muted dash-drill-secondary">
                  Desk:{" "}
                  <EntityRef
                    table="projects"
                    id={r.project_id}
                    label={r.desk_name}
                    noGlyph
                  />
                </div>
              ) : null}
              {showTask && r.task_id ? (
                <div className="muted dash-drill-secondary">
                  <EntityRef
                    table="tasks"
                    id={r.task_id}
                    label={`${r.task_short_id ? `${r.task_short_id} ` : ""}${
                      r.task_title || "task"
                    }`}
                    noGlyph
                  />
                  {approvalLinksWorkItems(r) ? (
                    <>
                      {" · "}
                      <button
                        type="button"
                        className="link-btn"
                        data-testid="approval-work-items-link"
                        onClick={() => openTaskWorkItems(drawer, r.task_id as string)}
                      >
                        Work items →
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
              {pending ? (
                <div className="tb-actions">
                  {isOptionQuestion(r) ? (
                    <ApprovalOptionButtons
                      options={approvalOptions(r) ?? []}
                      className=""
                      disabled={busy === r.id}
                      onPick={(option) => void verdict(r, "approved", option)}
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={busy === r.id}
                      onClick={() => void verdict(r, "approved")}
                    >
                      Approve
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy === r.id}
                    onClick={() => void verdict(r, "rejected")}
                  >
                    Reject
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
