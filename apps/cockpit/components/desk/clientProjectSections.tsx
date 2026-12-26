"use client";

import { useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { ApprovalsByDeskPanel } from "@/components/ApprovalsByDeskPanel";
import { CasesPanel } from "@/components/CasesPanel";
import { DeskGoalsPanel } from "@/components/DeskGoalsPanel";
import { DeskMemoryListPanel, DeskScratchPanel } from "@/components/DeskMemoryPanel";
import { ProjectCleanupPanel } from "@/components/ProjectCleanupPanel";
import { ProjectCloseOutPanel } from "@/components/ProjectCloseOutPanel";
import { WorkflowTemplatesPanel } from "@/components/WorkflowTemplatesPanel";
import {
  AGENT_RUNTIME_KIND_LABELS,
  filterProjectWorkTasks,
  type ProjectDetail,
} from "@/lib/projects";

function agentKindLabel(kind: string | null | undefined): string {
  if (!kind) return "— unknown kind —";
  return AGENT_RUNTIME_KIND_LABELS[kind] || kind;
}

function triggerModeLabel(mode: string | null | undefined): string {
  if (mode === "instant") return "instant";
  if (mode === "scheduled") return "scheduled";
  return mode || "—";
}

function DeskTool({
  id,
  label,
  count,
  defaultOpen = false,
  children,
}: {
  id: string;
  label: string;
  count?: number | null;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="desk-tool" data-desk-tool={id}>
      <button
        type="button"
        className="desk-tool-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="desk-tool-label">{label}</span>
        {count != null ? <span className="desk-tool-count">{count}</span> : null}
        <span className="desk-tool-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open ? <div className="desk-tool-body">{children}</div> : null}
    </div>
  );
}

function wfLabel(
  shortId: string | null | undefined,
  title: string | null | undefined,
  id: string,
): string {
  const t = (title || "").trim();
  if (shortId && t) return `${shortId} · ${t}`;
  if (shortId) return shortId;
  if (t) return t;
  return `Task ${id.slice(0, 8)}`;
}

function TaskRef({
  task,
}: {
  task: { id: string; short_id?: string | null; title: string | null };
}) {
  return (
    <EntityRef
      table="tasks"
      id={task.id}
      label={wfLabel(task.short_id, task.title, task.id)}
      noGlyph
    />
  );
}

export type ProjectPanelDeskToolsProps = {
  projectId: string;
  detail: ProjectDetail;
  onSaved: () => void;
  reload: () => void;
  /** When set, hide role-heavy desk tools (scratch, memory, goals). */
  clientWorkOnly?: boolean;
};

export function ProjectPanelDeskTools({
  projectId,
  detail,
  onSaved,
  reload,
  clientWorkOnly = false,
}: ProjectPanelDeskToolsProps) {
  const { related, binding, health, project } = detail;
  const agents = detail.agents ?? [];
  const agent = detail.agent ?? agents.find((a) => a.is_default) ?? null;
  const counts = health.child_counts;
  const cull = detail.cull ?? null;
  const schedules = detail.schedules ?? [];
  const workflows = detail.workflows ?? { templates: [], active: [] };
  const dispatched = detail.dispatched_work ?? [];
  const nowTasks = filterProjectWorkTasks(related.tasks ?? [], "now");
  const doneTasks = filterProjectWorkTasks(related.tasks ?? [], "done");
  const nextTasks = filterProjectWorkTasks(related.tasks ?? [], "next");
  const LIVE_WI = ["pending", "claimed", "running"];
  const liveWorkItems = (related.work_items ?? []).filter((w) =>
    LIVE_WI.includes((w.status || "").toLowerCase()),
  );
  const doneWorkItems = (related.work_items ?? []).filter(
    (w) => !LIVE_WI.includes((w.status || "").toLowerCase()),
  );

  return (
      <div className="desk-tools">
        <h3 className="desk-tools-head">Desk tools</h3>

        <DeskTool
          id="work"
          label="Work triage"
          count={nowTasks.length + liveWorkItems.length}
          defaultOpen
        >
          <h4 className="project-work-section-title">Now</h4>
          {nowTasks.length || liveWorkItems.length ? (
          <ul className="drawer-activity">
            {nowTasks.map((t) => (
              <li key={t.id}>
                <span className="atype">{t.status}</span>
                <span className="asummary">
                  <TaskRef task={t} />
                </span>
              </li>
            ))}
            {liveWorkItems.map((w) => (
              <li key={w.id}>
                <span className="when">
                  {w.created_at
                    ? new Date(w.created_at).toLocaleDateString()
                    : "—"}
                </span>
                <span className="atype">{w.status}</span>
                <span className="asummary">
                  <EntityRef
                    table="work_items"
                    id={w.id}
                    label={w.kind || undefined}
                    noGlyph
                  />
                  {w.branch ? ` · ${w.branch}` : ""}
                </span>
              </li>
            ))}
          </ul>
          ) : (
            <p className="task-desc related-list-empty">Nothing in flight.</p>
          )}

          <h4 className="project-work-section-title">Next</h4>
          {nextTasks.length ? (
            <ul className="drawer-activity">
              {nextTasks.map((t) => (
                <li key={t.id}>
                  <span className="atype">{t.status}</span>
                  <span className="asummary">
                    <TaskRef task={t} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-desc related-list-empty">
              Queue empty (scheduled templates have their own card below).
            </p>
          )}

          <h4 className="project-work-section-title">Done</h4>
          {doneTasks.length || doneWorkItems.length ? (
          <ul className="drawer-activity">
            {doneTasks.map((t) => (
              <li key={t.id}>
                <span className="atype">{t.status}</span>
                <span className="asummary">
                  <TaskRef task={t} />
                </span>
              </li>
            ))}
            {doneWorkItems.map((w) => (
              <li key={w.id}>
                <span className="when">
                  {w.created_at
                    ? new Date(w.created_at).toLocaleDateString()
                    : "—"}
                </span>
                <span className="atype">{w.status}</span>
                <span className="asummary">
                  <EntityRef
                    table="work_items"
                    id={w.id}
                    label={w.kind || undefined}
                    noGlyph
                  />
                  {w.branch ? ` · ${w.branch}` : ""}
                </span>
              </li>
            ))}
          </ul>
          ) : (
            <p className="task-desc related-list-empty">No completed work yet.</p>
          )}
        </DeskTool>

        <DeskTool
          id="workflows"
          label="Workflows"
          count={workflows.templates.length + workflows.active.length}
        >
          <WorkflowTemplatesPanel
            projectId={projectId}
            templates={workflows.templates}
            title="Workflow Templates"
            onSaved={() => {
              reload();
              onSaved();
            }}
          />

          <h4 className="project-work-section-title">Workflows</h4>
          {workflows.active.length ? (
            <ul className="drawer-activity">
              {/* §2: the workflow parent and each step were plain text, and
                  the approver / step desks were names only. All three are
                  records (the workflow run and its steps are tasks). */}
              {workflows.active.map((wf) => (
                <li key={wf.id}>
                  <span className="atype">{wf.status}</span>
                  <span className="asummary">
                    <EntityRef
                      table="tasks"
                      id={wf.id}
                      label={wfLabel(wf.short_id, wf.title, wf.id)}
                      noGlyph
                    />
                    {` · ${wf.step_count} steps · Approved by: `}
                    {wf.approver_project_id ? (
                      <EntityRef
                        table="projects"
                        id={wf.approver_project_id}
                        label={wf.approver_project_name || undefined}
                        noGlyph
                      />
                    ) : (
                      "owner"
                    )}
                  </span>
                  {wf.children?.length ? (
                    <ul className="drawer-activity project-wf-children">
                      {wf.children.map((c) => (
                        <li key={c.task_id}>
                          <span className="atype">{c.status}</span>
                          <span className="asummary">
                            {`#${c.position ?? "?"} `}
                            <EntityRef
                              table="tasks"
                              id={c.task_id}
                              label={c.short_id || undefined}
                              noGlyph
                            />
                            {c.is_external && c.project_id ? (
                              <>
                                {" · → "}
                                <EntityRef
                                  table="projects"
                                  id={c.project_id}
                                  label={c.project_name || undefined}
                                  noGlyph
                                />
                              </>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-desc related-list-empty">No active workflows.</p>
          )}

          {dispatched.length ? (
            <>
              <h4 className="project-work-section-title">Dispatched elsewhere</h4>
              <ul className="drawer-activity">
                {dispatched.map((d) => (
                  <li key={d.project_id || d.project_name || "desk"}>
                    <span className="atype">outbound</span>
                    <span className="asummary">
                      {d.project_id ? (
                        <EntityRef
                          table="projects"
                          id={d.project_id}
                          label={d.project_name || undefined}
                          noGlyph
                        />
                      ) : (
                        d.project_name || "desk"
                      )}
                      {": "}
                      {(d.tasks || []).map((t, i) => (
                        <span key={t.task_id}>
                          {i > 0 ? ", " : ""}
                          <EntityRef
                            table="tasks"
                            id={t.task_id}
                            label={t.short_id || t.title || undefined}
                            noGlyph
                          />
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </DeskTool>

        <DeskTool id="scheduled" label="Scheduled templates" count={schedules.length}>
          {schedules.length ? (
          <ul className="drawer-activity">
            {/* §2: a scheduled template IS a task row, and `job_name` names
                the routine that fires it — both were plain text. */}
            {schedules.map((s) => (
              <li key={s.id}>
                <span className="atype">
                  {s.schedule_enabled ? "on" : "off"}
                </span>
                <span className="asummary">
                  <EntityRef
                    table="tasks"
                    id={s.id}
                    label={wfLabel(s.short_id, s.title, s.id)}
                    noGlyph
                  />
                  {s.schedule_cron ? ` · ${s.schedule_cron}` : ""}
                  {s.scheduled_action ? ` · ${s.scheduled_action}` : ""}
                  {s.job_name ? (
                    <>
                      {" · "}
                      <EntityRef table="ops_jobs" id={s.job_name} noGlyph />
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          ) : (
            <p className="task-desc related-list-empty">No scheduled templates.</p>
          )}
        </DeskTool>

        <DeskTool id="approvals" label="Approvals">
          <ApprovalsByDeskPanel key={`appr-${projectId}`} projectId={projectId} />
        </DeskTool>

        <DeskTool id="agents" label="Agents &amp; routing" count={agents.length || null}>
          {binding ? (
            <p className={binding.ok ? "binding-ok" : "binding-bad"}>
              {binding.ok
                ? `✅ Satisfiable — ${binding.route_detail}`
                : `⛔ Unsatisfiable — ${binding.missing}`}
            </p>
          ) : (
            <p className="task-desc related-list-empty">No route resolved.</p>
          )}

          <dl className="drawer-dl">
            <div className="drawer-row">
              <dt>Default agent</dt>
              <dd>
                {agent ? (
                  <>
                    <EntityRef
                      table="agent_runtimes"
                      id={agent.id}
                      label={agent.name || undefined}
                      noGlyph
                    />
                    {!agent.enabled ? " (disabled)" : ""}
                    {agent.kind ? (
                      <span className="hint">
                        {" "}
                        · {agentKindLabel(agent.kind)}
                      </span>
                    ) : null}
                  </>
                ) : (
                  "— none bound —"
                )}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Dispatch mode</dt>
              <dd>
                {binding?.mode || "—"}
                {binding?.mode ? ` (${binding.mode_source})` : ""}
                {binding?.mode_source === "derived" ? (
                  <span className="hint">
                    {" "}
                    — not declared on the project; inferred from the runtime&apos;s
                    jobs
                  </span>
                ) : null}
              </dd>
            </div>
            <div className="drawer-row">
              <dt>Satisfying job</dt>
              <dd>
                {binding?.job_name ? (
                  <EntityRef table="ops_jobs" id={binding.job_name} noGlyph />
                ) : (
                  "— none —"
                )}
              </dd>
            </div>
          </dl>

          <h4 className="drawer-subhead">
            Agents linked to this project ({agents.length})
          </h4>
          {agents.length ? (
            <ul className="related-list project-agents-list">
              {agents.map((a) => (
                <li key={a.id} className="project-agent-row">
                  <div className="related-list-row inert">
                    <span className="related-list-name">
                      {a.is_default ? (
                        <span className="chip chip-CB related-list-chip">
                          default
                        </span>
                      ) : (
                        <span className="chip chip-shared related-list-chip">
                          job
                        </span>
                      )}
                      <span
                        className={`chip related-list-chip ${
                          a.enabled ? "chip-CB" : "chip-LD"
                        }`}
                      >
                        {a.enabled ? "on" : "off"}
                      </span>
                      <EntityRef
                        table="agent_runtimes"
                        id={a.id}
                        label={a.name || undefined}
                        noGlyph
                      />
                      <span className="hint">
                        {" "}
                        · {agentKindLabel(a.kind)}
                        {a.kind ? ` (${a.kind})` : ""}
                      </span>
                    </span>
                  </div>
                  {a.jobs.length ? (
                    <ul className="drawer-activity project-agent-jobs">
                      {a.jobs.map((t) => (
                        <li key={t.name}>
                          <span className="atype">
                            {t.link === "project" ? "project job" : "runtime"}
                          </span>
                          <span className="asummary">
                            <span
                              className={`chip related-list-chip ${
                                t.enabled ? "chip-CB" : "chip-shared"
                              }`}
                            >
                              {t.enabled ? "on" : "off"}
                            </span>{" "}
                            <span
                              className={`chip related-list-chip ${
                                t.trigger_mode === "scheduled"
                                  ? "chip-LD"
                                  : "chip-shared"
                              }`}
                            >
                              {triggerModeLabel(t.trigger_mode)}
                            </span>{" "}
                            {/* §2: routine names were plain text here. */}
                            <EntityRef table="ops_jobs" id={t.name} noGlyph />
                            {t.schedule_cron ? (
                              <span className="hint"> · {t.schedule_cron}</span>
                            ) : null}
                            {t.satisfies_route ? (
                              <span className="hint"> · route</span>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="task-desc related-list-empty">
                      {a.is_default
                        ? "Default agent has no jobs on this runtime yet."
                        : "No jobs listed for this agent."}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-desc related-list-empty">
              No agents linked yet. Bind a default runtime in Edit, or set{" "}
              <code>job_definitions.project_id</code> on a fleet job.
            </p>
          )}

          <p className="task-desc drawer-footnote">
            Default agent is <code>projects.default_runtime_id</code>. Other
            agents appear when an <code>ops.job_definitions</code> row sets{" "}
            <code>project_id</code> to this project. Trigger modes are each
            job&apos;s <code>trigger_mode</code> (
            <code>instant</code> / <code>scheduled</code>
            ). Route status comes from <code>project_dispatch_route()</code>.
          </p>
        </DeskTool>

        {!clientWorkOnly ? (
          <>
            <DeskTool id="scratch" label="Scratch">
              <DeskScratchPanel projectId={projectId} />
            </DeskTool>

            <DeskTool id="memory" label="Memory">
              <DeskMemoryListPanel projectId={projectId} />
            </DeskTool>

            <DeskTool id="goals" label="Goals">
              <DeskGoalsPanel projectId={projectId} />
            </DeskTool>
          </>
        ) : null}

        <DeskTool id="notes" label="Notes" count={related.notes.length}>
          {related.notes.length ? (
            <ul className="drawer-activity">
              {related.notes.slice(0, 15).map((n) => (
                <li key={n.id}>
                  <span className="when">
                    {n.occurred_at || n.created_at
                      ? new Date(
                          (n.occurred_at || n.created_at) as string,
                        ).toLocaleDateString()
                      : "—"}
                  </span>
                  <span className="atype">{n.section || "note"}</span>
                  <span className="asummary">{n.body}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="task-desc related-list-empty">No notes yet.</p>
          )}
        </DeskTool>

        <DeskTool id="cases" label="Cases">
          <CasesPanel
            key={`cases-${projectId}`}
            accountId={related.account?.id}
            projectId={projectId}
          />
        </DeskTool>

        <DeskTool id="health" label="Health" count={health.child_total}>
          <ul className="project-health">
            <li>
              {health.has_slug ? "✅" : "⚠️"} slug{" "}
              {health.has_slug ? "present" : "missing"}
            </li>
            <li>
              {health.has_sow ? "✅" : "⚠️"} Scope of Work{" "}
              {health.has_sow ? "present" : "missing"}
            </li>
            {health.unowned ? (
              <li>
                ⚠️ unowned — <code>owner_user_id</code> is null, so this row is
                invisible to every owner-scoped surface
              </li>
            ) : null}
          </ul>
          <dl className="drawer-dl">
            <div className="drawer-row">
              <dt>Tasks</dt>
              <dd>{counts.tasks}</dd>
            </div>
            <div className="drawer-row">
              <dt>Work items</dt>
              <dd>{counts.work_items}</dd>
            </div>
            <div className="drawer-row">
              <dt>Notes</dt>
              <dd>{counts.notes}</dd>
            </div>
            <div className="drawer-row">
              <dt>Activity links</dt>
              <dd>{counts.activities}</dd>
            </div>
            <div className="drawer-row">
              <dt>Field history</dt>
              <dd>{counts.field_history}</dd>
            </div>
            <div className="drawer-row">
              <dt>Scorecards</dt>
              <dd>{counts.scorecards}</dd>
            </div>
            <div className="drawer-row">
              <dt>Total children</dt>
              <dd>{health.child_total}</dd>
            </div>
          </dl>
          <p className="task-desc drawer-footnote">
            {health.delete_eligible
              ? "Zero children by this count — delete is offered in the Cleanup card. The gate that answers is the RPC's, counted from the registry, which is wider than this block."
              : `Has ${health.child_total} child row(s) by this count, so a delete would be refused — it would have to be merged or converted. Notes and field history are polymorphic (keyed by the literal 'projects'), so a plain delete would orphan them rather than cascade.`}{" "}
            These six counts come from <code>project_child_counts</code>; the
            Cleanup card quotes the wider registry set the RPCs actually use.
          </p>
        </DeskTool>

        <DeskTool id="closeout" label="Close out">
          <ProjectCloseOutPanel
            projectId={projectId}
            status={typeof project.status === "string" ? project.status : null}
            endDate={typeof project.end_date === "string" ? project.end_date : null}
            startDate={
              typeof project.start_date === "string" ? project.start_date : null
            }
            cull={cull}
            embedded
            onChanged={() => {
              reload();
              onSaved();
            }}
          />
        </DeskTool>

        <DeskTool id="cleanup" label={cull ? "Cleanup · culled" : "Cleanup"}>
          <ProjectCleanupPanel
            projectId={projectId}
            projectName={project.name}
            projectStatus={
              typeof project.status === "string" ? project.status : null
            }
            cull={cull}
            embedded
            onChanged={() => {
              // Re-read the detail so the culled banner, the status and the health
              // counts all reflect what the RPC just did — rather than leaving the
              // drawer showing pre-action state next to a success receipt.
              reload();
              onSaved();
            }}
          />
        </DeskTool>
      </div>

  );
}
