"use client";

import { useDomains } from "@/components/DomainsProvider";
import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import {
  CONVERT_FINAL_STATUSES,
  CONVERT_FINAL_STATUS_DEFAULT,
  CONVERT_FINAL_STATUS_HINT,
  CONVERT_PRIORITY_DEFAULT,
  type ConvertFinalStatus,
  PROJECT_CONVERT_CAVEATS,
  PROJECT_MERGE_APPROVAL_EFFECT,
  PROJECT_MERGE_IRREVERSIBILITY_WARNING,
  childKeyLabel,
  type ProjectChildCountsPayload,
  type ProjectChildRow,
  type ProjectCullState,
  type ProjectDeleteReceipt,
  type ProjectUndoReceipt,
} from "@/lib/projectCleanup";
import type { ProjectListItem } from "@/lib/projects";

/**
 * Project cleanup affordances — rollout 7c-0c, spec §8.4.2 (D19, D20, D24,
 * E28/E39/E40).
 *
 * Three actions, each a thin caller of an RPC that already shipped in 7c-0b.
 * The rules this component holds to, and why:
 *
 *  1. **Nothing is the default action.** Every one of these is destructive or
 *     irreversible, so each sits behind an explicit confirm step and none is
 *     the primary button on the drawer.
 *  2. **The confirm dialogs quote the REGISTRY counts**, per table, from
 *     `entity_merge_child_counts` — the same enumeration the RPCs reparent and
 *     gate from. Not `project_child_counts`, which has no column for four of
 *     the ten active registry rows and would under-report a merge.
 *  3. **Eligibility is never decided here.** The delete button is always
 *     offered; the RPC's gate is what answers, and its refusal (`has_children`
 *     + per-table counts) is rendered as the answer. A client-side pre-judgement
 *     would be a second enumeration, and it would be stale.
 *  4. **Receipts and errors render verbatim.** Every RPC returns a jsonb
 *     receipt or raises; both are shown as-is, including the raw JSON. A prose
 *     paraphrase of a refusal is how the next reader loses the diagnosis.
 *  5. **Merge does not merge.** It mints a pending `graph_entity_merge` card.
 *     See `lib/projectCleanup.ts` and the merge route for why — and for the
 *     dispatcher gap that means approving one is currently a no-op.
 */

type Mode = null | "merge" | "delete" | "convert";

type MergeMint = {
  ok: true;
  minted: boolean;
  already_pending?: boolean;
  approval_id: string;
  title?: string;
  winner: { id: string; name: string | null };
  loser: { id: string; name: string | null };
  child_counts: Record<string, unknown>;
};

function Json({ value }: { value: unknown }) {
  return (
    <pre className="cleanup-receipt">
      <code>{JSON.stringify(value, null, 2)}</code>
    </pre>
  );
}

/** Per-table breakdown, built from the registry rows so a counted zero is
 * visible as a zero rather than as an absent key. */
function ChildTable({
  rows,
  blockingOnly = false,
}: {
  rows: ProjectChildRow[];
  blockingOnly?: boolean;
}) {
  const shown = blockingOnly ? rows.filter((r) => r.blocks_delete) : rows;
  return (
    <table className="cleanup-counts">
      <thead>
        <tr>
          <th>Child</th>
          <th>Table</th>
          <th>Rows</th>
          <th>Blocks delete</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((r) => (
          <tr key={r.key} className={r.count > 0 ? "has-rows" : undefined}>
            <td>{r.label}</td>
            <td>
              <code>{r.table}</code>
              {r.type_column ? (
                <span className="hint">
                  {" "}
                  ({r.type_column}=&apos;{r.type_literal}&apos;)
                </span>
              ) : null}
            </td>
            <td>{r.error ? <span className="binding-bad">uncountable</span> : r.count}</td>
            <td>{r.blocks_delete ? "yes" : "no"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ProjectCleanupPanel({
  projectId,
  projectName,
  projectStatus,
  cull,
  onChanged,
  embedded = false,
}: {
  projectId: string;
  projectName: string | null;
  projectStatus: string | null;
  cull: ProjectCullState;
  onChanged: () => void;
  /** When true, omit the outer section/h3 — the parent tab strip owns the label. */
  embedded?: boolean;
}) {
  const wrapClass = embedded
    ? "cleanup-section project-tab-panel"
    : "drawer-section cleanup-section";
  const { activeDomainOptions } = useDomains();
  const [mode, setMode] = useState<Mode>(null);
  const [counts, setCounts] = useState<ProjectChildCountsPayload | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [busy, setBusy] = useState(false);

  // Per-action outcome. Kept separate so a delete refusal is not overwritten by
  // an unrelated convert error.
  const [deleteReceipt, setDeleteReceipt] = useState<ProjectDeleteReceipt | null>(null);
  const [undoReceipt, setUndoReceipt] = useState<ProjectUndoReceipt | null>(null);
  const [mergeReceipt, setMergeReceipt] = useState<MergeMint | null>(null);
  const [convertReceipt, setConvertReceipt] = useState<Record<string, unknown> | null>(null);
  // The status the SOURCE project lands on (the operator, 2026-08-10). Defaults to
  // `cancelled` — what conversion has always done, and the only choice that
  // leaves the source soft-deleted and therefore undoable.
  const [finalStatus, setFinalStatus] = useState<ConvertFinalStatus>(
    CONVERT_FINAL_STATUS_DEFAULT,
  );
  const [actionError, setActionError] = useState<string | null>(null);

  // Form state
  const [reason, setReason] = useState("");
  const [otherId, setOtherId] = useState("");
  const [survivor, setSurvivor] = useState<"this" | "other">("this");
  const [targetId, setTargetId] = useState("");
  const [priority, setPriority] = useState(String(CONVERT_PRIORITY_DEFAULT));
  const [domain, setDomain] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const loadCounts = useCallback(async () => {
    setCountsError(null);
    try {
      setCounts(
        await apiGet<ProjectChildCountsPayload>(
          `/cockpit/api/projects/${projectId}/child-counts`,
        ),
      );
    } catch (e) {
      setCounts(null);
      setCountsError(e instanceof Error ? e.message : String(e));
    }
  }, [projectId]);

  const loadProjects = useCallback(async () => {
    try {
      const res = await apiGet<{ projects: ProjectListItem[] }>("/cockpit/api/projects");
      setProjects((res.projects || []).filter((p) => p.id !== projectId));
    } catch {
      setProjects([]);
    }
  }, [projectId]);

  useEffect(() => {
    if (!mode) return;
    setConfirmed(false);
    setActionError(null);
    void loadCounts();
    if (mode === "merge" || mode === "convert") void loadProjects();
  }, [mode, loadCounts, loadProjects]);

  // T#######: drawer Refresh refetches the open action's counts/targets in place.
  useOnDrawerRefresh(() => {
    if (!mode) return;
    void loadCounts();
    if (mode === "merge" || mode === "convert") void loadProjects();
  });

  const other = useMemo(
    () => projects.find((p) => p.id === otherId) || null,
    [projects, otherId],
  );

  const thisLabel = projectName || projectId;

  async function run<T>(fn: () => Promise<T>, onOk: (v: T) => void) {
    setBusy(true);
    setActionError(null);
    try {
      onOk(await fn());
      onChanged();
    } catch (e) {
      // Verbatim — this is the RPC's own message (a raise, or a suppression
      // refusal), forwarded unedited by the route.
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /* ---------------------------------------------------------------- *
   * Culled state — the reversal affordance (D24)
   * ---------------------------------------------------------------- */
  if (cull) {
    return (
      <section className={wrapClass}>
        {embedded ? null : <h3>Culled</h3>}
        <p className="binding-bad">
          ⛔ Soft-deleted {new Date(cull.deleted_at).toLocaleString()} by{" "}
          <code>{cull.deleted_by || "—"}</code>. Status was{" "}
          <strong>{cull.prior_status ?? "(null)"}</strong>, now{" "}
          <strong>{projectStatus ?? "(null)"}</strong>.
        </p>
        <dl className="drawer-dl">
          <div className="drawer-row">
            <dt>Reason</dt>
            <dd>{cull.reason || <span className="hint">— none given —</span>}</dd>
          </div>
          <div className="drawer-row">
            <dt>Log row</dt>
            <dd>
              <code>{cull.log_id}</code>
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Child counts at cull</dt>
            <dd>
              <code>{JSON.stringify(cull.child_counts)}</code>
            </dd>
          </div>
        </dl>
        <p className="task-desc drawer-footnote">
          This is a soft delete: a status flip plus an open{" "}
          <code>project_delete_log</code> row. Undo restores the{" "}
          <strong>recorded</strong> prior status ({cull.prior_status ?? "null"}),
          not a hardcoded <code>active</code> — a project that was{" "}
          <code>completed</code> comes back completed. The row is still in{" "}
          <code>public.projects</code>; nothing was hard-deleted.
        </p>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            void run<{ ok: boolean; receipt: ProjectUndoReceipt }>(
              () =>
                apiSend<{ ok: boolean; receipt: ProjectUndoReceipt }>(
                  `/cockpit/api/projects/${projectId}/undo-delete`,
                  "POST",
                ),
              (r) => setUndoReceipt(r.receipt),
            )
          }
        >
          {busy ? "Undoing…" : "Undo delete"}
        </button>
        {actionError ? <div className="error">{actionError}</div> : null}
        {undoReceipt ? (
          <>
            <p className={undoReceipt.ok ? "binding-ok" : "binding-bad"}>
              {undoReceipt.ok
                ? `Restored to "${undoReceipt.restored_status ?? "(null)"}".`
                : undoReceipt.message}
            </p>
            <Json value={undoReceipt} />
          </>
        ) : null}
      </section>
    );
  }

  /* ---------------------------------------------------------------- *
   * Live project — the three affordances
   * ---------------------------------------------------------------- */
  return (
    <section className={wrapClass}>
      {embedded ? null : <h3>Cleanup</h3>}
      <p className="task-desc">
        Merge, delete or convert this project. Each is confirmed explicitly and
        none of them is undoable except delete (which is soft). The eligibility
        rules live in the database — the button is always offered and the
        database answers.
      </p>

      <div className="cleanup-actions">
        <button
          type="button"
          className="btn"
          onClick={() => setMode(mode === "merge" ? null : "merge")}
        >
          Merge…
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setMode(mode === "delete" ? null : "delete")}
        >
          Delete…
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setMode(mode === "convert" ? null : "convert")}
        >
          Convert to task…
        </button>
      </div>

      {mode && countsError ? (
        <div className="error">Could not read child counts: {countsError}</div>
      ) : null}

      {mode && counts ? (
        <div className="cleanup-countsblock">
          <h4 className="drawer-subhead">
            What this project holds — {counts.total} child row(s)
          </h4>
          <ChildTable rows={counts.rows} />
          <p className="task-desc drawer-footnote">
            Counted by{" "}
            <code>entity_merge_child_counts(&apos;projects&apos;, id)</code>, the
            registry-driven function the merge reparents and the delete gate
            counts from — so this table is the same enumeration the RPC will use,
            not a second one.
            {counts.reconciliation.registry_only.length ? (
              <>
                {" "}
                The drawer&apos;s Health block reads the narrower{" "}
                <code>project_child_counts</code>, which has no column for{" "}
                {counts.reconciliation.registry_only
                  .map((r) => `${childKeyLabel(r.key)} (${r.count})`)
                  .join(", ")}{" "}
                — so it under-reports what a merge moves. This dialog quotes the
                registry.
              </>
            ) : null}
            {counts.reconciliation.mismatched.length ? (
              <>
                {" "}
                <strong className="binding-bad">
                  The two count sources DISAGREE on a shared key:{" "}
                  {counts.reconciliation.mismatched
                    .map(
                      (m) =>
                        `${childKeyLabel(m.key)} registry=${m.registry} vs narrow=${m.narrow}`,
                    )
                    .join("; ")}
                  . Reported, not reconciled — treat the registry as
                  authoritative and raise this before acting.
                </strong>
              </>
            ) : null}
          </p>
        </div>
      ) : null}

      {/* ------------------------------ MERGE ------------------------------ */}
      {mode === "merge" ? (
        <div className="cleanup-dialog">
          <h4 className="drawer-subhead">Merge</h4>
          <p className="binding-bad">⚠️ {PROJECT_MERGE_IRREVERSIBILITY_WARNING}</p>
          <p className="binding-bad">⚠️ {PROJECT_MERGE_APPROVAL_EFFECT}</p>
          <p className="task-desc">
            This button does <strong>not</strong> merge. It mints a pending{" "}
            <code>graph_entity_merge</code> approval card naming the winner, the
            loser and the child counts that would move. Never-auto-merge is a
            hard invariant; the operator&apos;s approve-click on that card is what would
            execute it.
          </p>

          <label className="field">
            <span>Merge with</span>
            <select value={otherId} onChange={(e) => setOtherId(e.target.value)}>
              <option value="">— pick a project —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id} {p.status ? `(${p.status})` : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Which one survives?</span>
            <select
              value={survivor}
              onChange={(e) => setSurvivor(e.target.value as "this" | "other")}
            >
              <option value="this">This project — &quot;{thisLabel}&quot; wins</option>
              <option value="other">
                The other project wins{other ? ` — "${other.name || other.id}"` : ""}
              </option>
            </select>
          </label>

          {other ? (
            <p className="task-desc">
              <strong>
                &quot;{survivor === "this" ? other.name || other.id : thisLabel}&quot;
              </strong>{" "}
              would be reparented onto{" "}
              <strong>
                &quot;{survivor === "this" ? thisLabel : other.name || other.id}&quot;
              </strong>{" "}
              and then deleted.
              {survivor === "other" && counts ? (
                <>
                  {" "}
                  Moving {counts.total} child row(s) off this project — see the
                  table above.
                </>
              ) : null}
              {survivor === "this" ? (
                <>
                  {" "}
                  The counts above are for <em>this</em> project; the losing
                  project&apos;s own counts are quoted on the minted card.
                </>
              ) : null}
            </p>
          ) : null}

          <label className="field checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              I understand a projects merge deletes the losing row and cannot be
              undone.
            </span>
          </label>

          <button
            type="button"
            className="btn danger"
            disabled={busy || !otherId || !confirmed}
            onClick={() =>
              void run<MergeMint>(
                () =>
                  apiSend<MergeMint>(`/cockpit/api/projects/${projectId}/merge`, "POST", {
                    winner_id: survivor === "this" ? projectId : otherId,
                    loser_id: survivor === "this" ? otherId : projectId,
                  }),
                (r) => setMergeReceipt(r),
              )
            }
          >
            {busy ? "Minting…" : "Mint merge approval card"}
          </button>

          {actionError ? <div className="error">{actionError}</div> : null}
          {mergeReceipt ? (
            <>
              <p className="binding-ok">
                {mergeReceipt.already_pending
                  ? "A pending merge card for this exact pair already exists — not minted again."
                  : "Pending card minted. Nothing merged."}{" "}
                Approval <code>{mergeReceipt.approval_id}</code>.
              </p>
              <Json value={mergeReceipt} />
            </>
          ) : null}
        </div>
      ) : null}

      {/* ------------------------------ DELETE ------------------------------ */}
      {mode === "delete" ? (
        <div className="cleanup-dialog">
          <h4 className="drawer-subhead">Delete</h4>
          <p className="task-desc">
            Soft delete: a status flip to <code>cancelled</code> plus an open{" "}
            <code>project_delete_log</code> row recording the prior status, so it
            can be undone from this drawer. Nothing is hard-deleted.
          </p>
          <p className="task-desc">
            Permitted only when every <strong>blocking</strong> child count is
            zero. Those are the rows marked &ldquo;blocks delete: yes&rdquo;
            above ({counts ? counts.blocking_total : "…"} in total). Field
            history does not block — the soft delete writes one itself, so
            blocking on it would make the gate refuse its own second use.
          </p>

          <label className="field">
            <span>Reason (recorded on the log row)</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. duplicate of the Globex project"
            />
          </label>

          <label className="field checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>Soft-delete &quot;{thisLabel}&quot;.</span>
          </label>

          <button
            type="button"
            className="btn danger"
            disabled={busy || !confirmed}
            onClick={() =>
              void run<{ ok: boolean; receipt: ProjectDeleteReceipt }>(
                () =>
                  apiSend<{ ok: boolean; receipt: ProjectDeleteReceipt }>(
                    `/cockpit/api/projects/${projectId}/delete`,
                    "POST",
                    { reason: reason || null },
                  ),
                (r) => setDeleteReceipt(r.receipt),
              )
            }
          >
            {busy ? "Deleting…" : "Soft-delete this project"}
          </button>

          {actionError ? <div className="error">{actionError}</div> : null}
          {deleteReceipt ? (
            deleteReceipt.ok ? (
              <>
                <p className="binding-ok">
                  Soft-deleted. Prior status{" "}
                  <strong>{deleteReceipt.prior_status ?? "(null)"}</strong> →{" "}
                  <strong>cancelled</strong>. Log row{" "}
                  <code>{deleteReceipt.log_id}</code>. Reversible from this
                  drawer.
                </p>
                <Json value={deleteReceipt} />
              </>
            ) : (
              <>
                <p className="binding-bad">
                  ⛔ Refused — <code>{deleteReceipt.reason}</code>.{" "}
                  {deleteReceipt.message}
                </p>
                {deleteReceipt.child_counts ? (
                  <p className="task-desc">
                    Blocking children:{" "}
                    {Object.entries(deleteReceipt.child_counts)
                      .filter(([k]) => k !== "_total")
                      .map(([k, v]) => `${childKeyLabel(k)}: ${String(v)}`)
                      .join(", ") || "none reported"}
                    . The project&apos;s status is untouched.
                  </p>
                ) : null}
                <Json value={deleteReceipt} />
              </>
            )
          ) : null}
        </div>
      ) : null}

      {/* ----------------------------- CONVERT ----------------------------- */}
      {mode === "convert" ? (
        <div className="cleanup-dialog">
          <h4 className="drawer-subhead">Convert to task</h4>
          <ul className="project-health">
            {PROJECT_CONVERT_CAVEATS.map((c) => (
              <li key={c}>⚠️ {c}</li>
            ))}
          </ul>
          <p className="task-desc">
            The target is <strong>required</strong> and must be an existing,
            live project: the source&apos;s{" "}
            {counts ? counts.total : "…"} child row(s) listed above re-home onto
            it. The source is then soft-deleted through the same gate, so it
            stays reversible in that half.
          </p>

          <label className="field">
            <span>Target project (required)</span>
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">— pick a target project —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id} {p.status ? `(${p.status})` : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Priority (1–5)</span>
            <input
              type="number"
              min={1}
              max={5}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </label>

          <label className="field">
            <span>Domain</span>
            <select value={domain} onChange={(e) => setDomain(e.target.value)}>
              <option value="">— default (shared) —</option>
              {activeDomainOptions().map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Leave this project as</span>
            <select
              value={finalStatus}
              onChange={(e) => setFinalStatus(e.target.value as ConvertFinalStatus)}
            >
              {CONVERT_FINAL_STATUSES.map((sName) => (
                <option key={sName} value={sName}>
                  {sName}
                  {sName === CONVERT_FINAL_STATUS_DEFAULT ? " (default)" : ""}
                </option>
              ))}
            </select>
            {/* The consequence is stated in place because it is not symmetric:
                only `cancelled` keeps the delete half reversible. */}
            <p className="task-desc">{CONVERT_FINAL_STATUS_HINT[finalStatus]}</p>
          </label>

          <label className="field checkbox">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              Convert &quot;{thisLabel}&quot; into one backlog task under the
              target, re-homing its children onto the target.
            </span>
          </label>

          <button
            type="button"
            className="btn danger"
            disabled={busy || !targetId || !confirmed}
            onClick={() =>
              void run<{ ok: boolean; receipt: Record<string, unknown> }>(
                () =>
                  apiSend<{ ok: boolean; receipt: Record<string, unknown> }>(
                    `/cockpit/api/projects/${projectId}/convert`,
                    "POST",
                    {
                      target_project_id: targetId,
                      priority: Number(priority) || CONVERT_PRIORITY_DEFAULT,
                      domain: domain || null,
                      final_status: finalStatus,
                    },
                  ),
                (r) => setConvertReceipt(r.receipt),
              )
            }
          >
            {busy ? "Converting…" : "Convert to a backlog task"}
          </button>

          {actionError ? <div className="error">{actionError}</div> : null}
          {convertReceipt ? (
            <>
              <p className="binding-ok">
                Task <code>{String(convertReceipt.task_id)}</code> minted in{" "}
                <strong>{String(convertReceipt.task_status)}</strong> under the
                target project. The source is now{" "}
                <strong>{String(convertReceipt.final_status ?? "cancelled")}</strong>
                {convertReceipt.soft_deleted === false
                  ? " — NOT soft-deleted, so this conversion's project half cannot be undone."
                  : " and soft-deleted, so its delete half is reversible."}{" "}
                Either way the children stay on the target and the task is not
                retracted.
              </p>
              <Json value={convertReceipt} />
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
