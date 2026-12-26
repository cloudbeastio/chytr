"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import {
  deskPageHref,
  deskPageLinkAllowed,
} from "@/lib/desk/deskViews";
import { EntityRef } from "@/components/EntityRef";
import { legacyBareOpenId } from "@/lib/deepLink";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  AGENT_RUNTIME_KIND_LABELS,
  PROJECT_TYPE_LABELS,
  PROJECT_TYPE_VALUES,
  type ProjectType,
} from "@/lib/projects";
import {
  ZERO_ORG_COUNTS,
  type OrgStructureConfigWarning,
  type OrgStructureCounts,
  type OrgStructureDegraded,
  type OrgStructureProject,
  type OrgStructureRoot,
  type OrgStructureScheduledJob,
} from "@/lib/orgStructure";

type TreeNode = {
  project: OrgStructureProject;
  children: TreeNode[];
};

function normalizeCounts(raw: unknown): OrgStructureCounts {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    open: n(c.open),
    scheduled: n(c.scheduled),
    stuck: n(c.stuck),
    qa: n(c.qa),
    review: n(c.review),
    dispatched: n(c.dispatched),
  };
}

function nestTree(
  projects: OrgStructureProject[],
  rootId: string | null,
): { rooted: TreeNode[]; unassigned: TreeNode[] } {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const childrenOf = new Map<string, OrgStructureProject[]>();
  const tops: OrgStructureProject[] = [];

  for (const p of projects) {
    if (rootId && p.id === rootId) continue;
    const parentOk =
      !!p.parent_id &&
      p.parent_id !== p.id &&
      byId.has(p.parent_id);
    if (parentOk) {
      const list = childrenOf.get(p.parent_id!) ?? [];
      list.push(p);
      childrenOf.set(p.parent_id!, list);
    } else {
      // parent_id NULL or dangling — Unassigned lane (§G.6)
      tops.push(p);
    }
  }

  function build(parentId: string): TreeNode[] {
    const kids = childrenOf.get(parentId) ?? [];
    return kids
      .slice()
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
      .map((project) => ({
        project,
        children: build(project.id),
      }));
  }

  const rooted = rootId ? build(rootId) : [];
  // Collect every id under root so Unassigned does not re-list them.
  const underRoot = new Set<string>();
  function walk(nodes: TreeNode[]) {
    for (const n of nodes) {
      underRoot.add(n.project.id);
      walk(n.children);
    }
  }
  walk(rooted);

  const unassigned = tops
    .filter((p) => !underRoot.has(p.id))
    .slice()
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
    .map((project) => ({
      project,
      children: build(project.id),
    }));

  return { rooted, unassigned };
}

/** Tones that correspond 1:1 to a `tasks.status` the board can filter on, so
 * the count can link to a genuinely PRE-FILTERED list rather than the generic
 * `/tasks` page (which would just be a different flavour of dead end). The
 * other three — open / scheduled / dispatched — are derived buckets with no
 * matching `BOARD_COLUMNS` value, so they link to the desk's tasks unfiltered
 * by status. */
const COUNT_STATUS: Partial<Record<string, string>> = {
  stuck: "stuck",
  qa: "qa",
  review: "review",
};

function CountIcon({
  label,
  value,
  tone,
  hidden,
  projectId,
}: {
  label: string;
  value: number;
  tone: "open" | "scheduled" | "stuck" | "qa" | "review" | "dispatched";
  hidden?: boolean;
  /** When given, the tile links to the desk's task board (§2: counts were
   * plain numbers with nothing behind them). */
  projectId?: string;
}) {
  if (hidden) return null;
  const body = (
    <>
      <span className="org-count-label">{label}</span>
      <span className="org-count-n">{value}</span>
    </>
  );
  if (!projectId || value === 0) {
    return (
      <span
        className={`org-count org-count-${tone}`}
        title={label}
        aria-label={`${label}: ${value}`}
      >
        {body}
      </span>
    );
  }
  const status = COUNT_STATUS[tone];
  const href = `/tasks?project=${encodeURIComponent(projectId)}${
    status ? `&status=${status}` : ""
  }`;
  return (
    <a
      className={`org-count org-count-${tone}`}
      href={href}
      title={`${label} — open this desk's tasks`}
      aria-label={`${label}: ${value}`}
      onClick={(e) => e.stopPropagation()}
    >
      {body}
    </a>
  );
}

function modeLabel(mode: string | null | undefined): string {
  if (mode === "instant") return "Instant";
  if (mode === "drain") return "Drain";
  return "";
}

function normalizeJobs(raw: unknown): OrgStructureScheduledJob[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((row) => {
    const j = (row && typeof row === "object" ? row : {}) as Record<
      string,
      unknown
    >;
    return {
      name: typeof j.name === "string" ? j.name : null,
      schedule_cron:
        typeof j.schedule_cron === "string" ? j.schedule_cron : null,
      enabled: Boolean(j.enabled),
      command: typeof j.command === "string" ? j.command : null,
    };
  });
}

function normalizeWarnings(raw: unknown): OrgStructureConfigWarning[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((row) => {
      const w = (row && typeof row === "object" ? row : {}) as Record<
        string,
        unknown
      >;
      const code = typeof w.code === "string" ? w.code : "";
      const message = typeof w.message === "string" ? w.message : code;
      if (!code && !message) return null;
      return { code: code || "warning", message };
    })
    .filter((w): w is OrgStructureConfigWarning => w != null);
}

function AgentModeLine({ project }: { project: OrgStructureProject }) {
  const rt = project.default_runtime ?? null;
  const source = project.mode_source ?? "none";
  const effective = project.mode ?? project.dispatch_mode ?? null;
  const agentLabel = rt?.name?.trim() || null;
  const kindHint = rt?.runtime
    ? AGENT_RUNTIME_KIND_LABELS[rt.runtime] || rt.runtime
    : null;
  const modeText = modeLabel(effective);

  if (!agentLabel) {
    return (
      <div
        className="org-agent-line org-agent-gap"
        title="No projects.default_runtime_id bound"
      >
        <span className="org-agent-name">No default agent</span>
        <span className="org-agent-sep" aria-hidden="true">
          |
        </span>
        <span className="org-agent-mode org-mode-none">unset</span>
      </div>
    );
  }

  return (
    <div
      className={`org-agent-line org-mode-src-${source}`}
      title={kindHint ? `runtime: ${kindHint}` : undefined}
      // The card itself is a button that opens the desk; a nested record link
      // must not also fire that.
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      role="presentation"
    >
      {/* §2: the default agent was plain text on every org card. */}
      <span className="org-agent-name">
        {rt?.id ? (
          <EntityRef table="agent_runtimes" id={rt.id} label={agentLabel} noGlyph />
        ) : (
          agentLabel
        )}
      </span>
      <span className="org-agent-sep" aria-hidden="true">
        |
      </span>
      {modeText ? (
        <span
          className={`org-agent-mode org-mode-${effective} ${
            source === "derived" ? "org-mode-derived" : ""
          }`}
          title={
            source === "derived"
              ? "Inferred from runtime jobs — project.dispatch_mode is null"
              : source === "declared"
                ? "Declared on projects.dispatch_mode"
                : undefined
          }
        >
          {modeText}
          {source === "derived" ? (
            <span className="org-mode-tag"> inferred</span>
          ) : null}
        </span>
      ) : (
        <span className="org-agent-mode org-mode-none">undeclared</span>
      )}
    </div>
  );
}

function JobsSummary({ jobs }: { jobs: OrgStructureScheduledJob[] }) {
  const [open, setOpen] = useState(false);
  const total = jobs.length;
  const on = jobs.filter((j) => j.enabled).length;
  if (total === 0) {
    return (
      <div className="org-jobs org-jobs-empty" aria-label="Scheduled jobs">
        0 jobs
      </div>
    );
  }
  return (
    <div className="org-jobs">
      <button
        type="button"
        className="org-jobs-summary"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {total} job{total === 1 ? "" : "s"} · {on} on
        <span className="org-jobs-chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open ? (
        <ul
          className="org-jobs-list"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          role="presentation"
        >
          {jobs.map((j) => (
            <li
              key={`${j.name ?? "?"}-${j.schedule_cron ?? ""}`}
              className={
                j.enabled ? "org-job org-job-on" : "org-job org-job-off"
              }
            >
              <span
                className={`org-job-state ${j.enabled ? "on" : "off"}`}
                aria-label={j.enabled ? "enabled" : "disabled"}
              >
                {j.enabled ? "on" : "off"}
              </span>
              {/* §2: routine names on the org card were plain text. */}
              <span className="org-job-name">
                {j.name ? (
                  <EntityRef table="ops_jobs" id={j.name} label={j.name} noGlyph />
                ) : (
                  "(unnamed)"
                )}
              </span>
              {j.schedule_cron ? (
                <span className="org-job-cron">{j.schedule_cron}</span>
              ) : null}
              {j.command ? (
                <span className="org-job-cmd" title={j.command}>
                  {j.command}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ProjectCard({
  project,
  parentOptions,
  degraded,
  busy,
  onOpen,
  onAssign,
  taskFirst,
}: {
  project: OrgStructureProject;
  parentOptions: { id: string; name: string }[];
  degraded: OrgStructureDegraded;
  busy: boolean;
  onOpen: () => void;
  onAssign: (
    id: string,
    fields: { parent_id?: string | null; project_type?: string | null },
  ) => Promise<void>;
  taskFirst: boolean;
}) {
  const counts = normalizeCounts(project.counts);
  const jobs = normalizeJobs(project.scheduled);
  const warnings = normalizeWarnings(project.config_warnings);
  const typeLabel =
    project.project_type &&
    (PROJECT_TYPE_VALUES as readonly string[]).includes(project.project_type)
      ? PROJECT_TYPE_LABELS[project.project_type as ProjectType]
      : project.project_type || "unset";

  const eligibleParents = parentOptions.filter((o) => o.id !== project.id);
  const deskName = project.name || project.slug || project.id;
  const showDeskLink =
    taskFirst && deskPageLinkAllowed(project.project_type ?? null);

  return (
    <article
      className="org-card"
      role="button"
      tabIndex={0}
      aria-label={`Open ${deskName}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      style={
        {
          opacity: busy ? 0.55 : 1,
        } as CSSProperties
      }
    >
      <div className="org-card-top">
        {showDeskLink ? (
          <Link
            href={deskPageHref(project.id)}
            className="org-card-name org-card-name-link"
            onClick={(e) => e.stopPropagation()}
          >
            {deskName}
          </Link>
        ) : (
          <span className="org-card-name">{deskName}</span>
        )}
        <span className="org-type-chip">{typeLabel}</span>
      </div>

      <AgentModeLine project={project} />

      {warnings.length ? (
        <ul className="org-warnings" aria-label="Config warnings">
          {warnings.map((w) => (
            <li key={w.code} className={`org-warn org-warn-${w.code}`}>
              {w.message}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="org-counts" aria-label="Task counts">
        <CountIcon
          label="open"
          value={counts.open}
          tone="open"
          projectId={project.id}
        />
        <CountIcon
          label="scheduled"
          value={counts.scheduled}
          tone="scheduled"
          hidden={degraded.scheduled && counts.scheduled === 0}
          projectId={project.id}
        />
        <CountIcon
          label="stuck"
          value={counts.stuck}
          tone="stuck"
          projectId={project.id}
        />
        <CountIcon
          label="QA"
          value={counts.qa ?? 0}
          tone="qa"
          hidden={!counts.qa}
          projectId={project.id}
        />
        <CountIcon
          label="review"
          value={counts.review}
          tone="review"
          projectId={project.id}
        />
        <CountIcon
          label="dispatched"
          value={counts.dispatched}
          tone="dispatched"
          hidden={degraded.dispatched && counts.dispatched === 0}
          projectId={project.id}
        />
      </div>

      <JobsSummary jobs={jobs} />

      {!degraded.skills && project.skills?.length ? (
        // §2: skill chips were plain text. A skill is a record with its own
        // drawer body (SkillBody), so each chip opens it.
        <div
          className="org-skills"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          role="presentation"
        >
          {project.skills.slice(0, 4).map((s) => (
            <span key={s.id} className="org-skill-chip">
              <EntityRef
                table="skills"
                id={s.id}
                label={s.title || s.slug || undefined}
                noGlyph
              />
            </span>
          ))}
        </div>
      ) : null}

      {/* Inline parenting + type — extension beyond §G.6 for assign-in-place. */}
      {project.project_type !== "root" ? (
        <div
          className="org-inline"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <label className="org-inline-fld">
            <span>Parent</span>
            <select
              aria-label={`Parent for ${project.name || project.id}`}
              value={project.parent_id || ""}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                void onAssign(project.id, {
                  parent_id: v === "" ? null : v,
                });
              }}
            >
              <option value="">Unassigned</option>
              {eligibleParents.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label className="org-inline-fld">
            <span>Type</span>
            <select
              aria-label={`Type for ${project.name || project.id}`}
              value={project.project_type || ""}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                void onAssign(project.id, {
                  project_type: v === "" ? null : v,
                });
              }}
            >
              <option value="">unset</option>
              {PROJECT_TYPE_VALUES.filter((t) => t !== "root").map((t) => (
                <option key={t} value={t}>
                  {PROJECT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
    </article>
  );
}

const COLLAPSE_KEY = "cockpit.desks.collapsed";

function readCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((id): id is string => typeof id === "string" && id.length > 0),
    );
  } catch {
    return new Set();
  }
}

function writeCollapsed(ids: Set<string>) {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...ids]));
  } catch {
    /* ignore quota / private mode */
  }
}

function SubDesksCard({
  nodes,
  onOpen,
}: {
  nodes: TreeNode[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="org-card org-subdesks" role="group" aria-label="Sub desks">
      <div className="org-card-top">
        <span className="org-card-name">
          {nodes.length} sub desk{nodes.length === 1 ? "" : "s"}
        </span>
      </div>
      <ul className="org-subdesks-list">
        {nodes.map((n) => {
          const name = n.project.name || n.project.slug || n.project.id;
          const nested = n.children.length;
          return (
            <li key={n.project.id}>
              <button
                type="button"
                className="org-subdesk-row"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(n.project.id);
                }}
              >
                <span className="org-subdesk-name">{name}</span>
                {nested > 0 ? (
                  <span className="org-subdesk-nested">
                    {nested} below
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type BranchProps = {
  parentOptions: { id: string; name: string }[];
  degraded: OrgStructureDegraded;
  busyId: string | null;
  collapsedIds: Set<string>;
  onOpen: (id: string) => void;
  onAssign: (
    id: string,
    fields: { parent_id?: string | null; project_type?: string | null },
  ) => Promise<void>;
  onToggleCollapse: (id: string) => void;
  taskFirst: boolean;
};

function DeskNode({
  node,
  parentOptions,
  degraded,
  busyId,
  collapsedIds,
  onOpen,
  onAssign,
  onToggleCollapse,
  taskFirst,
}: BranchProps & { node: TreeNode }) {
  const kidCount = node.children.length;
  const collapsed = kidCount > 0 && collapsedIds.has(node.project.id);

  return (
    <div className="org-branch">
      <ProjectCard
        project={node.project}
        parentOptions={parentOptions}
        degraded={degraded}
        busy={busyId === node.project.id}
        onOpen={() => onOpen(node.project.id)}
        onAssign={onAssign}
        taskFirst={taskFirst}
      />
      {kidCount > 0 ? (
        <>
          <button
            type="button"
            className={`org-collapse${collapsed ? " is-collapsed" : ""}`}
            aria-expanded={!collapsed}
            aria-label={
              collapsed
                ? `Expand ${kidCount} sub desks`
                : `Collapse ${kidCount} sub desks`
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(node.project.id);
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {collapsed ? `▸ ${kidCount}` : "▾"}
          </button>
          {collapsed ? (
            <ul className="org-tree org-tree-has-toggle">
              <li className="org-tree-item">
                <SubDesksCard nodes={node.children} onOpen={onOpen} />
              </li>
            </ul>
          ) : (
            <TreeBlock
              nodes={node.children}
              parentOptions={parentOptions}
              degraded={degraded}
              busyId={busyId}
              collapsedIds={collapsedIds}
              onOpen={onOpen}
              onAssign={onAssign}
              onToggleCollapse={onToggleCollapse}
              taskFirst={taskFirst}
              hasToggle
            />
          )}
        </>
      ) : null}
    </div>
  );
}

function TreeBlock({
  nodes,
  parentOptions,
  degraded,
  busyId,
  collapsedIds,
  onOpen,
  onAssign,
  onToggleCollapse,
  taskFirst,
  root,
  hasToggle,
}: BranchProps & {
  nodes: TreeNode[];
  /** Root-level list — no inbound connector lines. */
  root?: boolean;
  hasToggle?: boolean;
}) {
  if (!nodes.length) return null;
  return (
    <ul
      className={`org-tree${root ? " org-tree-root" : ""}${
        hasToggle ? " org-tree-has-toggle" : ""
      }`}
    >
      {nodes.map((n) => (
        <li key={n.project.id} className="org-tree-item">
          <DeskNode
            node={n}
            parentOptions={parentOptions}
            degraded={degraded}
            busyId={busyId}
            collapsedIds={collapsedIds}
            onOpen={onOpen}
            onAssign={onAssign}
            onToggleCollapse={onToggleCollapse}
            taskFirst={taskFirst}
          />
        </li>
      ))}
    </ul>
  );
}

export function OrgStructureBoard({
  userId: _userId,
  viewToggle,
}: {
  userId: string;
  /** Team ↔ List switch rendered by the Desks workspace. */
  viewToggle?: ReactNode;
}) {
  const drawer = useEntityDrawerOptional();
  const taskFirst = useTaskFirst();
  const legacyOpenHandled = useRef(false);
  const [root, setRoot] = useState<OrgStructureRoot>(null);
  const [projects, setProjects] = useState<OrgStructureProject[]>([]);
  const [degraded, setDegraded] = useState<OrgStructureDegraded>({
    scheduled: false,
    dispatched: true,
    skills: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // T#######: completed desks hidden by default; toggle keeps history one click away.
  const [showCompleted, setShowCompleted] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setCollapsedIds(readCollapsed());
  }, []);

  function onToggleCollapse(id: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeCollapsed(next);
      return next;
    });
  }

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = showCompleted ? "?include_completed=1" : "";
      const res = await apiGet<{
        root: OrgStructureRoot;
        projects: OrgStructureProject[];
        degraded?: OrgStructureDegraded;
      }>(`/cockpit/api/org-structure${qs}`);
      setRoot(res.root ?? null);
      setProjects(
        (res.projects || []).map((p) => ({
          ...p,
          counts: normalizeCounts(p.counts ?? ZERO_ORG_COUNTS),
          skills: Array.isArray(p.skills) ? p.skills : [],
          unassigned: Boolean(p.unassigned),
          default_runtime: p.default_runtime ?? null,
          dispatch_mode: p.dispatch_mode ?? null,
          mode: p.mode ?? null,
          mode_source: p.mode_source ?? "none",
          scheduled: normalizeJobs(p.scheduled),
          config_warnings: normalizeWarnings(p.config_warnings),
        })),
      );
      setDegraded(
        res.degraded ?? {
          scheduled: false,
          dispatched: true,
          skills: false,
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [showCompleted]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    // Bare legacy ids only, once on mount: re-running on every `drawer`
    // change re-opened `?open=tasks:<id>` as a project (T#######).
    if (legacyOpenHandled.current) return;
    const id = legacyBareOpenId(window.location.search);
    if (id && drawer) {
      legacyOpenHandled.current = true;
      drawer.openEntity("projects", id);
    }
  }, [drawer]);

  const { rooted, unassigned } = useMemo(
    () => nestTree(projects, root?.id ?? null),
    [projects, root],
  );

  const unassignedCount = useMemo(() => {
    let n = 0;
    function walk(nodes: TreeNode[]) {
      for (const node of nodes) {
        n += 1;
        walk(node.children);
      }
    }
    walk(unassigned);
    return n;
  }, [unassigned]);

  const parentOptions = useMemo(() => {
    const opts: { id: string; name: string }[] = [];
    for (const p of projects) {
      opts.push({
        id: p.id,
        name: p.name || p.slug || p.id,
      });
    }
    return opts.sort((a, b) => a.name.localeCompare(b.name));
  }, [projects]);

  const rootAsProject: OrgStructureProject | null = useMemo(() => {
    if (!root) return null;
    const full = projects.find((p) => p.id === root.id);
    if (full) return full;
    return {
      id: root.id,
      slug: root.slug,
      name: root.name,
      project_type: root.project_type,
      parent_id: null,
      owner_user_id: null,
      unowned: false,
      counts: ZERO_ORG_COUNTS,
      skills: [],
      unassigned: false,
      default_runtime: null,
      dispatch_mode: null,
      mode: null,
      mode_source: "none",
      scheduled: [],
      config_warnings: [],
    };
  }, [root, projects]);

  async function onAssign(
    id: string,
    fields: { parent_id?: string | null; project_type?: string | null },
  ) {
    setBusyId(id);
    setError(null);
    // Optimistic local update
    setProjects((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              ...fields,
              unassigned:
                (fields.parent_id !== undefined
                  ? fields.parent_id
                  : p.parent_id) == null &&
                (fields.project_type !== undefined
                  ? fields.project_type
                  : p.project_type) !== "root",
            }
          : p,
      ),
    );
    try {
      await apiSend(`/cockpit/api/projects/${id}`, "PATCH", fields);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void load();
    } finally {
      setBusyId(null);
    }
  }

  function openProject(id: string) {
    drawer?.openEntity("projects", id);
  }

  return (
    <div className="tb-wrap org-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Desks</h1>
          <p>
            Org chart by parent. Click a desk to open the project drawer;
            assign parent / type inline.
          </p>
          <p className="mirror-count">
            {projects.length} desk{projects.length === 1 ? "" : "s"}
            {unassignedCount
              ? ` — ${unassignedCount} unassigned`
              : ""}
            {degraded.scheduled || degraded.dispatched || degraded.skills
              ? " — some counts degraded until later waves"
              : ""}
          </p>
          <label className="org-show-completed">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(e) => setShowCompleted(e.target.checked)}
            />{" "}
            Show completed
          </label>
        </div>
        {viewToggle ? (
          <>
            <div className="tb-spacer" />
            {viewToggle}
          </>
        ) : null}
      </div>

      {error ? <div className="error">{error}</div> : null}

      {error ? null : !rootAsProject ? (
        <div className="empty">
          No active root project (slug owner / project_type=root). Seed W1 first.
        </div>
      ) : (
        <div className="org-layout">
          <section className="org-lane org-lane-root" aria-label="Desks">
            <div className="org-chart-scroll">
              <div className="org-chart">
                <ul className="org-tree org-tree-root">
                  <li className="org-tree-item">
                    <DeskNode
                      node={{ project: rootAsProject, children: rooted }}
                      parentOptions={parentOptions}
                      degraded={degraded}
                      busyId={busyId}
                      collapsedIds={collapsedIds}
                      onOpen={openProject}
                      onAssign={onAssign}
                      onToggleCollapse={onToggleCollapse}
                      taskFirst={taskFirst}
                    />
                  </li>
                </ul>
              </div>
            </div>
          </section>

          <section className="org-lane org-lane-unassigned" aria-label="Unassigned">
            <div className="org-lane-head">
              <h2>Unassigned</h2>
              <span className="tb-count">{unassignedCount}</span>
            </div>
            {unassigned.length === 0 ? (
              <div className="tb-empty">All desks parented</div>
            ) : (
              <div className="org-chart-scroll">
                <div className="org-chart">
                  <TreeBlock
                    nodes={unassigned}
                    parentOptions={parentOptions}
                    degraded={degraded}
                    busyId={busyId}
                    collapsedIds={collapsedIds}
                    onOpen={openProject}
                    onAssign={onAssign}
                    onToggleCollapse={onToggleCollapse}
                    taskFirst={taskFirst}
                    root
                  />
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
