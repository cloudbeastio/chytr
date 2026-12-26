"use client";

import { useEffect, useMemo, useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { apiGet, apiSend } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import { useDomains } from "@/components/DomainsProvider";
import type { ProjectDetail } from "@/lib/projects";
import { OWNER_USER_ID, type Task } from "@/lib/types";

export type TaskTagOption = { slug: string; label: string };

export type TaskEntityLink = {
  id: string;
  name: string | null;
};

/** Linked CRM rows the edit form can set via task_links. */
export type TaskEditLinks = {
  account: TaskEntityLink | null;
  contact: TaskEntityLink | null;
  deal: TaskEntityLink | null;
  campaign: TaskEntityLink | null;
};

function dueDateInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  // timestamptz → date input (YYYY-MM-DD) in local calendar of the ISO prefix
  return String(iso).slice(0, 10);
}

/** Store date-only as noon UTC so the calendar day is stable across PT/UTC. */
function dueDateToIso(dateOnly: string): string | null {
  const d = dateOnly.trim();
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new Error("due_date must be YYYY-MM-DD");
  }
  return `${d}T12:00:00.000Z`;
}

/** Same shape as dueDateToIso — kept separate on purpose, matching this
 * file's small-date-helper duplication style rather than sharing one across
 * two semantically distinct fields. */
function hiddenUntilToIso(dateOnly: string): string | null {
  const d = dateOnly.trim();
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw new Error("hidden_until must be YYYY-MM-DD");
  }
  return `${d}T12:00:00.000Z`;
}

function toDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** hidden_until quick-picks (T#######) — fill the field, don't save. */
const HIDE_QUICK_PICKS: Array<{ label: string; days?: number; months?: number; quarter?: boolean }> = [
  { label: "1 week", days: 7 },
  { label: "1 month", months: 1 },
  { label: "next quarter", quarter: true },
  { label: "indefinitely", months: 600 }, // ~50 years
];

function hideQuickPickDate(pick: (typeof HIDE_QUICK_PICKS)[number]): string {
  const now = new Date();
  if (pick.quarter) {
    const month = now.getUTCMonth();
    const currentQStart = Math.floor(month / 3) * 3;
    const nextQStart = currentQStart + 3;
    const year = now.getUTCFullYear() + Math.floor(nextQStart / 12);
    const month0 = nextQStart % 12;
    return toDateOnly(new Date(Date.UTC(year, month0, 1)));
  }
  const d = new Date(now);
  if (pick.days) d.setUTCDate(d.getUTCDate() + pick.days);
  if (pick.months) d.setUTCMonth(d.getUTCMonth() + pick.months);
  return toDateOnly(d);
}

/**
 * Full task edit form — every operator-editable field in one place.
 * Status stays outside (stage RPCs). Project/assignee only while backlog/todo.
 */
export function TaskEditForm({
  task,
  runtimes,
  routingEditable,
  tags,
  availableTags,
  links,
  busy,
  onBusy,
  onError,
  onCancel,
  onSaved,
}: {
  task: Task;
  runtimes: AgentRuntime[];
  routingEditable: boolean;
  tags: TaskTagOption[];
  availableTags: TaskTagOption[];
  links: TaskEditLinks;
  busy: boolean;
  onBusy: (v: boolean) => void;
  onError: (msg: string | null) => void;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { activeDomainOptions } = useDomains();
  const [title, setTitle] = useState(task.title);
  const [desc, setDesc] = useState(task.description || "");
  const [priority, setPriority] = useState(task.priority);
  const [domain, setDomain] = useState(task.domain);
  const [dueDate, setDueDate] = useState(dueDateInputValue(task.due_date));
  const [hiddenUntil, setHiddenUntil] = useState(
    dueDateInputValue(task.hidden_until),
  );
  const [closeGate, setCloseGate] = useState(Boolean(task.human_approval_to_close));
  const [projectId, setProjectId] = useState(task.project_id || "");
  const [assigneeKey, setAssigneeKey] = useState(
    `${task.assignee_type}:${task.assignee_id}`,
  );
  const [verifierKey, setVerifierKey] = useState(
    task.verifier_id ? `${task.verifier_type}:${task.verifier_id}` : "",
  );
  const [reviewerKey, setReviewerKey] = useState(
    task.reviewer_id ? `${task.reviewer_type}:${task.reviewer_id}` : "",
  );
  const [tagSlugs, setTagSlugs] = useState(() => new Set(tags.map((t) => t.slug)));
  const [accountId, setAccountId] = useState(links.account?.id || "");
  const [contactId, setContactId] = useState(links.contact?.id || "");
  const [dealId, setDealId] = useState(links.deal?.id || "");
  const [campaignId, setCampaignId] = useState(links.campaign?.id || "");

  // Re-hydrate when the drawer opens a different task (or reload after save).
  useEffect(() => {
    setTitle(task.title);
    setDesc(task.description || "");
    setPriority(task.priority);
    setDomain(task.domain);
    setDueDate(dueDateInputValue(task.due_date));
    setHiddenUntil(dueDateInputValue(task.hidden_until));
    setCloseGate(Boolean(task.human_approval_to_close));
    setProjectId(task.project_id || "");
    setAssigneeKey(`${task.assignee_type}:${task.assignee_id}`);
    setVerifierKey(task.verifier_id ? `${task.verifier_type}:${task.verifier_id}` : "");
    setReviewerKey(task.reviewer_id ? `${task.reviewer_type}:${task.reviewer_id}` : "");
    setTagSlugs(new Set(tags.map((t) => t.slug)));
    setAccountId(links.account?.id || "");
    setContactId(links.contact?.id || "");
    setDealId(links.deal?.id || "");
    setCampaignId(links.campaign?.id || "");
  }, [task, tags, links]);

  const tagOptions = useMemo(() => {
    const bySlug = new Map<string, TaskTagOption>();
    for (const t of availableTags) bySlug.set(t.slug, t);
    for (const t of tags) if (!bySlug.has(t.slug)) bySlug.set(t.slug, t);
    return [...bySlug.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [availableTags, tags]);

  function toggleTag(slug: string) {
    setTagSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  /** Mirror server cascade: project change → account/deal from that project. */
  async function onProjectChange(next: string) {
    setProjectId(next);
    if (!next || next === task.project_id) return;
    try {
      const res = await apiGet<ProjectDetail & { ok?: boolean }>(
        `/cockpit/api/projects/${next}`,
      );
      const p = res.project || {};
      const clientId =
        typeof p.client_account_id === "string" ? p.client_account_id : "";
      const accountIdFromProject =
        typeof p.account_id === "string" ? p.account_id : "";
      setAccountId(clientId || accountIdFromProject || "");
      setDealId(typeof p.deal_id === "string" ? p.deal_id : "");
    } catch {
      // Server still cascades on save; local fields may lag until reload.
    }
  }

  async function save() {
    if (!title.trim()) return;
    onBusy(true);
    onError(null);
    try {
      if (!projectId.trim()) {
        throw new Error("project is required");
      }
      const patch: Record<string, unknown> = {
        title: title.trim(),
        description: desc.trim() || null,
        priority,
        domain,
        due_date: dueDateToIso(dueDate),
        hidden_until: hiddenUntilToIso(hiddenUntil),
        human_approval_to_close: closeGate,
        project_id: projectId.trim(),
        tag_slugs: [...tagSlugs],
        account_id: accountId || null,
        contact_id: contactId || null,
        deal_id: dealId || null,
        campaign_id: campaignId || null,
        // Verifier is editable at any status (unlike assignee) — "" clears it.
        verifier_type: verifierKey ? verifierKey.split(":")[0] : null,
        verifier_id: verifierKey ? verifierKey.split(":")[1] : null,
        reviewer_type: reviewerKey ? reviewerKey.split(":")[0] : null,
        reviewer_id: reviewerKey ? reviewerKey.split(":")[1] : null,
      };
      // Assignee stays backlog/todo-only — a live session is bound to who claimed it.
      // Project is always editable so a mis-routed task can be corrected.
      if (routingEditable) {
        const [assigneeType, assigneeId] = assigneeKey.split(":");
        patch.assignee_type = assigneeType;
        patch.assignee_id = assigneeId;
      }
      await apiSend(`/cockpit/api/tasks/${task.id}`, "PATCH", patch);
      onSaved();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className="tb-sect" style={{ marginTop: 0, borderTop: "none" }}>
      <h4>Edit task</h4>

      <div className="tb-edit-grid">
        <div className="form-field tb-edit-span2">
          <label htmlFor="tb-edit-title">Title</label>
          <input
            id="tb-edit-title"
            type="text"
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="form-field tb-edit-span2">
          <label htmlFor="tb-edit-desc">Description</label>
          <textarea
            id="tb-edit-desc"
            rows={5}
            value={desc}
            disabled={busy}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Optional context"
          />
        </div>

        <div className="form-field">
          <label htmlFor="tb-edit-priority">Priority</label>
          <select
            id="tb-edit-priority"
            value={priority}
            disabled={busy}
            onChange={(e) => setPriority(Number(e.target.value))}
          >
            {[1, 2, 3, 4, 5].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor="tb-edit-domain">Domain</label>
          <select
            id="tb-edit-domain"
            value={domain}
            disabled={busy}
            onChange={(e) => setDomain(e.target.value)}
          >
            {activeDomainOptions(domain).map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor="tb-edit-due">Due date</label>
          <input
            id="tb-edit-due"
            type="date"
            value={dueDate}
            disabled={busy}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label htmlFor="tb-edit-hidden-until">Hide until</label>
          <input
            id="tb-edit-hidden-until"
            type="date"
            value={hiddenUntil}
            disabled={busy}
            onChange={(e) => setHiddenUntil(e.target.value)}
          />
          <div className="tb-actions" style={{ marginTop: "0.35rem" }}>
            {HIDE_QUICK_PICKS.map((pick) => (
              <button
                key={pick.label}
                type="button"
                className="tb-btn-s"
                disabled={busy}
                onClick={() => setHiddenUntil(hideQuickPickDate(pick))}
              >
                {pick.label}
              </button>
            ))}
            {hiddenUntil ? (
              <button
                type="button"
                className="tb-btn-s"
                disabled={busy}
                onClick={() => setHiddenUntil("")}
              >
                Clear
              </button>
            ) : null}
          </div>
          <p className="tb-hint" style={{ marginTop: "0.35rem" }}>
            Keeps this task out of the default board window until this date
            (still findable in Backlog when open). Cleared automatically once
            the task moves to Todo/Doing/Review/Stuck.
          </p>
        </div>

        <div className="form-field">
          <label htmlFor="tb-edit-close-gate">Close gate</label>
          <label className="tb-check" htmlFor="tb-edit-close-gate">
            <input
              id="tb-edit-close-gate"
              type="checkbox"
              checked={closeGate}
              disabled={busy}
              onChange={(e) => setCloseGate(e.target.checked)}
            />
            Human approval to close
          </label>
          <p className="tb-hint" style={{ marginTop: "0.35rem" }}>
            On: Doing → Review (PR) → Done. Off: can Mark done from Todo/Doing.
          </p>
        </div>
      </div>

      <h4 style={{ marginTop: "1rem" }}>Routing</h4>
      <div className="tb-edit-grid">
        <div className="form-field tb-edit-span2">
          <EntitySelect
            label="Project"
            table="projects"
            valueKey="id"
            value={projectId}
            disabled={busy}
            inputId="tb-edit-project"
            onChange={(v) => void onProjectChange(v)}
            hint="Required. Changing project also updates account + deal from that project."
          />
        </div>
        {routingEditable ? (
          <div className="form-field tb-edit-span2">
            <label htmlFor="tb-edit-assignee">Assignee</label>
            <select
              id="tb-edit-assignee"
              value={assigneeKey}
              disabled={busy}
              onChange={(e) => setAssigneeKey(e.target.value)}
            >
              <option value={`user:${OWNER_USER_ID}`}>Me (the operator)</option>
              {runtimes.map((r) => (
                <option key={r.id} value={`agent_runtime:${r.id}`}>
                  {r.name} ({r.runtime})
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="tb-hint tb-edit-span2">
            Assignee is fixed once a task leaves Todo — a live agent session is
            already bound to it. Project can still be corrected above.
          </p>
        )}
      </div>

      <div className="tb-edit-grid">
        <div className="form-field tb-edit-span2">
          <label htmlFor="tb-edit-verifier">QA</label>
          <select
            id="tb-edit-verifier"
            value={verifierKey}
            disabled={busy}
            onChange={(e) => setVerifierKey(e.target.value)}
          >
            <option value="">None</option>
            <option value={`user:${OWNER_USER_ID}`}>Me (the operator)</option>
            {runtimes.map((r) => (
              <option key={r.id} value={`agent_runtime:${r.id}`}>
                {r.name} ({r.runtime})
              </option>
            ))}
          </select>
        </div>
        <div className="form-field tb-edit-span2">
          <label htmlFor="tb-edit-reviewer">Reviewer</label>
          <select
            id="tb-edit-reviewer"
            value={reviewerKey}
            disabled={busy}
            onChange={(e) => setReviewerKey(e.target.value)}
          >
            <option value="">None</option>
            <option value={`user:${OWNER_USER_ID}`}>Me (the operator)</option>
            {runtimes.map((r) => (
              <option key={r.id} value={`agent_runtime:${r.id}`}>
                {r.name} ({r.runtime})
              </option>
            ))}
          </select>
        </div>
      </div>

      <h4 style={{ marginTop: "1rem" }}>Linked entities</h4>
      <div className="tb-edit-grid">
        <div className="form-field tb-edit-span2">
          <EntitySelect
            label="Account"
            table="accounts"
            valueKey="id"
            value={accountId}
            disabled={busy}
            inputId="tb-edit-account"
            onChange={setAccountId}
            hint="Follows the project on project change (client account, else account). Edit after if needed."
          />
        </div>
        <div className="form-field tb-edit-span2">
          <EntitySelect
            label="Contact"
            table="contacts"
            valueKey="id"
            value={contactId}
            disabled={busy}
            inputId="tb-edit-contact"
            onChange={setContactId}
          />
        </div>
        <div className="form-field tb-edit-span2">
          <EntitySelect
            label="Deal"
            table="deals"
            valueKey="id"
            value={dealId}
            disabled={busy}
            inputId="tb-edit-deal"
            onChange={setDealId}
            hint="Follows the project on project change. Edit after if needed."
          />
        </div>
        <div className="form-field tb-edit-span2">
          <EntitySelect
            label="Campaign"
            table="campaigns"
            valueKey="id"
            value={campaignId}
            disabled={busy}
            inputId="tb-edit-campaign"
            onChange={setCampaignId}
          />
        </div>
      </div>

      <h4 style={{ marginTop: "1rem" }}>Tags</h4>
      {tagOptions.length === 0 ? (
        <p className="tb-hint">No tags defined.</p>
      ) : (
        <div className="tb-tag-grid">
          {tagOptions.map((tag) => (
            <label key={tag.slug} className="tb-check">
              <input
                type="checkbox"
                checked={tagSlugs.has(tag.slug)}
                disabled={busy}
                onChange={() => toggleTag(tag.slug)}
              />
              {tag.label}
            </label>
          ))}
        </div>
      )}

      <div className="tb-actions" style={{ marginTop: "0.85rem" }}>
        <button
          type="button"
          className="tb-btn-p"
          disabled={busy || !title.trim()}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className="tb-btn-s"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
