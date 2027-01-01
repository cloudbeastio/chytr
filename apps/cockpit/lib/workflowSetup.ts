import {
  defaultCreateTaskStep,
  type WorkflowActivityFilter,
  type WorkflowTemplateStep,
} from "@/lib/workflows";

/** Browser ping so Settings / project lists reload after a drawer save. */
export const WORKFLOWS_CHANGED_EVENT = "cb:workflows-changed";

export function notifyWorkflowsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(WORKFLOWS_CHANGED_EVENT));
}

/** Drawer id for create. Optional desk prefill: `new:<projectId>`. */
export function workflowCreateDrawerId(projectId?: string | null): string {
  const pid = (projectId || "").trim();
  return pid ? `new:${pid}` : "new";
}

export function parseWorkflowDrawerId(raw: string): {
  kind: "create" | "edit";
  id: string | null;
  projectId: string | null;
} {
  const value = (raw || "").trim();
  if (!value || value === "new") {
    return { kind: "create", id: null, projectId: null };
  }
  if (value.startsWith("new:")) {
    return { kind: "create", id: null, projectId: value.slice(4).trim() || null };
  }
  return { kind: "edit", id: value, projectId: null };
}

export function slugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "workflow";
}

export type WorkflowStarterId = "blank" | "calendar_brief" | "notion_extract";

export type WorkflowStarter = {
  id: WorkflowStarterId;
  label: string;
  blurb: string;
  defaultName: string;
};

export const WORKFLOW_STARTERS: WorkflowStarter[] = [
  {
    id: "blank",
    label: "Task chain",
    blurb: "One desk task. No activity trigger. Add more after save.",
    defaultName: "New workflow",
  },
  {
    id: "calendar_brief",
    label: "Calendar brief",
    blurb: "Before each meeting, an agent gets one task to write a brief.",
    defaultName: "Calendar brief",
  },
  {
    id: "notion_extract",
    label: "Notion extract",
    blurb: "Meeting note insert → one extract todo on this desk.",
    defaultName: "Notion extract",
  },
];

export function starterFilter(
  id: WorkflowStarterId,
): WorkflowActivityFilter | null {
  if (id === "calendar_brief") {
    return {
      on: "activities.insert_or_update",
      match: {
        type: "calendar_event",
        timed: true,
        not_status: ["cancelled"],
        attendee_count_gte: 1,
        occurred_at_within_days: 14,
      },
      exclude: { title_patterns: [] },
    };
  }
  if (id === "notion_extract") {
    return {
      on: "activities.insert_or_update",
      match: { type: "meeting_note" },
      exclude: { title_patterns: [] },
    };
  }
  return null;
}

export function starterClientKey(id: WorkflowStarterId): string {
  if (id === "calendar_brief") return "brief:{{event_id}}";
  if (id === "notion_extract") return "notion:{{source_id}}";
  return "";
}

export function starterStep(
  id: WorkflowStarterId,
  position: number,
  workflowName: string,
): WorkflowTemplateStep {
  const base = defaultCreateTaskStep(position);
  const title = workflowName.trim() || base.title;
  if (id === "calendar_brief") {
    return {
      ...base,
      title: "Brief: {{summary}}",
      // The meeting and the steps for the agent are added when the task is created (T#######).
      description: "Write a short brief that prepares me for this meeting.",
      assignee_type: null,
      assignee_id: null,
    };
  }
  if (id === "notion_extract") {
    return {
      ...base,
      title,
      description:
        "Run /meeting-ingest-note for this Notion note.\n" +
        "notion_page_id={{notion_page_id}}\n" +
        "activity_id={{activity_id}}\n" +
        "event_id={{event_id}}\n" +
        "occurred_at={{occurred_at}}\n" +
        "title={{summary}}\n" +
        "Claim this task. One note.",
    };
  }
  return { ...base, title };
}

/** The calendar starter needs a choice of agent before it can go live. */
export function missingAgent(filter: WorkflowActivityFilter | null, steps: WorkflowTemplateStep[]): boolean {
  return filter?.match?.type === "calendar_event" && steps.some((s) => s.assignee_type !== "agent_runtime" || !s.assignee_id);
}

export function describeFilter(filter: WorkflowActivityFilter | null): string {
  if (!filter) return "Manual only — apply from a desk or MCP. No activity mint.";
  const type = filter.match?.type || "activity";
  if (type === "meeting_note") return "Mints when a Notion meeting note lands.";
  if (type === "calendar_event") {
    const days = filter.match?.occurred_at_within_days ?? 14;
    return `One task for each meeting that starts within ${days} days. All-day, cancelled and declined events do not count.`;
  }
  return `Mints when a ${type} activity matches.`;
}

export function liveStateFromRow(
  status: string,
  enabled: boolean,
): "draft" | "active" | "paused" {
  if (status === "active" && enabled) return "active";
  if (status === "paused" || (status === "active" && !enabled)) return "paused";
  return "draft";
}

export function rowFromLiveState(live: "draft" | "active" | "paused"): {
  status: string;
  enabled: boolean;
} {
  if (live === "active") return { status: "active", enabled: true };
  if (live === "paused") return { status: "paused", enabled: false };
  // enabled: false, or a live workflow that is set back to draft would go on (T#######).
  return { status: "draft", enabled: false };
}
