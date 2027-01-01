"use client";

import { EntitySelect } from "@/components/EntitySelect";
import type { AgentRuntime } from "@/lib/cbmain";
import { useDomains } from "@/components/DomainsProvider";
import { OWNER_USER_ID } from "@/lib/types";
import type { TaskTagOption, WorkflowTemplateStep } from "@/lib/workflows";

/** One workflow step = one full task spec (not QuickCreate). */
export function WorkflowStepTaskEditor({
  step,
  index,
  homeProjectId,
  runtimes,
  tags,
  onChange,
  onRemove,
  canRemove,
  compact = false,
}: {
  step: WorkflowTemplateStep;
  index: number;
  homeProjectId: string;
  runtimes: AgentRuntime[];
  tags: TaskTagOption[];
  onChange: (patch: Partial<WorkflowTemplateStep>) => void;
  onRemove: () => void;
  canRemove: boolean;
  compact?: boolean;
}) {
  const { activeDomainOptions } = useDomains();
  const projectValue =
    step.project_ref === "absolute" && step.step_project_id
      ? step.step_project_id
      : homeProjectId;

  const assigneeKey =
    step.assignee_type === "agent_runtime" && step.assignee_id
      ? `agent_runtime:${step.assignee_id}`
      : step.assignee_type === "user" && step.assignee_id
        ? `user:${step.assignee_id}`
        : step.assignee_type
          ? `user:${OWNER_USER_ID}`
          : "";

  const selectedTags = new Set(step.tag_slugs ?? []);

  function setProject(next: string) {
    if (!next || next === homeProjectId) {
      onChange({ project_ref: "self", step_project_id: null });
      return;
    }
    onChange({ project_ref: "absolute", step_project_id: next });
  }

  function setAssignee(key: string) {
    if (key.startsWith("agent_runtime:")) {
      onChange({
        assignee_type: "agent_runtime",
        assignee_id: key.slice("agent_runtime:".length),
        human_gate: false,
      });
      return;
    }
    const id = key.startsWith("user:") ? key.slice("user:".length) : OWNER_USER_ID;
    onChange({ assignee_type: "user", assignee_id: id, human_gate: false });
  }

  function toggleTag(slug: string) {
    const next = new Set(selectedTags);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onChange({ tag_slugs: [...next] });
  }

  const assigneeField = (
    <label className="field">
      <span>Assignee</span>
      <select value={assigneeKey} onChange={(e) => setAssignee(e.target.value)}>
        {assigneeKey ? null : <option value="">Choose an agent…</option>}
        <option value={`user:${OWNER_USER_ID}`}>Me</option>
        {runtimes.map((r) => (
          <option key={r.id} value={`agent_runtime:${r.id}`}>
            {r.name || r.id}
            {r.enabled ? "" : " (off)"}
          </option>
        ))}
      </select>
    </label>
  );

  const extraFields = (
    <>
      <div className="form-row">
        <label className="field">
          <span>Priority</span>
          <select
            value={step.priority ?? 3}
            onChange={(e) => onChange({ priority: Number(e.target.value) })}
          >
            {[1, 2, 3, 4, 5].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Domain</span>
          <select
            value={step.domain ?? ""}
            onChange={(e) => onChange({ domain: e.target.value || null })}
          >
            <option value="">inherit desk</option>
            {activeDomainOptions(step.domain).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="form-row">
        <label className="field">
          <span>Due (days after mint)</span>
          <input
            type="number"
            min={0}
            value={step.due_offset_days ?? ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              onChange({
                due_offset_days: raw === "" ? null : Number(raw),
              });
            }}
            placeholder="none"
          />
        </label>
        <label className="field">
          <span>Close gate</span>
          <select
            value={step.human_approval_to_close ? "yes" : "no"}
            onChange={(e) =>
              onChange({ human_approval_to_close: e.target.value === "yes" })
            }
          >
            <option value="no">off — can mark done</option>
            <option value="yes">on — human approval to close</option>
          </select>
        </label>
      </div>

      <EntitySelect
        label="Project"
        table="projects"
        valueKey="id"
        value={projectValue}
        onChange={setProject}
        hint="Required. Home desk = self. Another desk = absolute (demotes if active)."
      />

      {compact ? null : assigneeField}

      <EntitySelect
        label="Account"
        table="accounts"
        valueKey="id"
        value={step.account_id ?? ""}
        onChange={(v) => onChange({ account_id: v || null })}
      />
      <EntitySelect
        label="Deal"
        table="deals"
        valueKey="id"
        value={step.deal_id ?? ""}
        onChange={(v) => onChange({ deal_id: v || null })}
      />
      <EntitySelect
        label="Campaign"
        table="campaigns"
        valueKey="id"
        value={step.campaign_id ?? ""}
        onChange={(v) => onChange({ campaign_id: v || null })}
      />

      <div className="field">
        <span>Tags</span>
        {tags.length ? (
          <div className="tb-tag-grid">
            {tags.map((tag) => (
              <label key={tag.slug} className="tb-check">
                <input
                  type="checkbox"
                  checked={selectedTags.has(tag.slug)}
                  onChange={() => toggleTag(tag.slug)}
                />
                {tag.label}
              </label>
            ))}
          </div>
        ) : (
          <p className="hint">No tags defined.</p>
        )}
      </div>
    </>
  );

  return (
    <fieldset className="wf-step">
      <legend>Task #{index + 1} · create_task</legend>

      <label className="field">
        <span>Title</span>
        <input
          value={step.title}
          onChange={(e) => onChange({ title: e.target.value })}
          required
        />
      </label>
      <label className="field">
        <span>Description</span>
        <textarea
          rows={compact ? 3 : 4}
          value={step.description ?? ""}
          onChange={(e) => onChange({ description: e.target.value || null })}
          placeholder="Task body. Tokens: {{notion_page_id}} {{activity_id}} {{event_id}} {{summary}}"
        />
      </label>

      {compact ? assigneeField : null}

      {compact ? (
        <details className="wf-step-more">
          <summary>More task fields</summary>
          {extraFields}
        </details>
      ) : (
        extraFields
      )}

      {canRemove ? (
        <button type="button" className="linkish" onClick={onRemove}>
          Remove task
        </button>
      ) : null}
    </fieldset>
  );
}
