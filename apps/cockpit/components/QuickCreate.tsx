"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { EntitySelect } from "@/components/EntitySelect";
import { Modal } from "@/components/Modal";
import { apiGet, apiSend } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import type { Domain } from "@/lib/domain";
import { useDomains } from "@/components/DomainsProvider";
import type { ProjectDetail } from "@/lib/projects";
import type { AssigneeType } from "@/lib/types";
import type { TaskTagOption } from "@/lib/workflows";

export type QuickCreateRelated = {
  type: string;
  id: string;
  label?: string;
};

export type QuickCreateMode = "task" | "comment" | null;

async function cascadeFromProject(
  projectId: string,
  setAccountId: (id: string) => void,
  setDealId: (id: string) => void,
): Promise<void> {
  if (!projectId) return;
  try {
    const res = await apiGet<ProjectDetail & { ok?: boolean }>(
      `/cockpit/api/projects/${projectId}`,
    );
    const p = res.project || {};
    const clientId =
      typeof p.client_account_id === "string" ? p.client_account_id : "";
    const accountIdFromProject =
      typeof p.account_id === "string" ? p.account_id : "";
    setAccountId(clientId || accountIdFromProject || "");
    setDealId(typeof p.deal_id === "string" ? p.deal_id : "");
  } catch {
    /* create still works; links can be set by hand */
  }
}

/** Compact New task / New comment buttons for a card. */
export function QuickCreateButtons({
  onTask,
  onComment,
}: {
  onTask: () => void;
  onComment: () => void;
}) {
  return (
    <div className="quick-create">
      <button type="button" className="btn btn-primary" onClick={onTask}>
        New task
      </button>
      <button type="button" className="btn" onClick={onComment}>
        New comment
      </button>
    </div>
  );
}

/** Modals for card-scoped create (task/comment linked to related entity). */
export function QuickCreateModals({
  userId,
  mode,
  related,
  defaultDomain = "shared",
  onClose,
}: {
  userId: string;
  mode: QuickCreateMode;
  related?: QuickCreateRelated;
  defaultDomain?: Domain;
  onClose: () => void;
}) {
  const { activeDomainOptions } = useDomains();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);

  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [taskDomain, setTaskDomain] = useState<Domain>(defaultDomain);
  const [closeGate, setCloseGate] = useState(false);
  const [assigneeKey, setAssigneeKey] = useState(`user:${userId}`);
  const [verifierKey, setVerifierKey] = useState("");
  const [reviewerKey, setReviewerKey] = useState("");
  const [priority, setPriority] = useState(3);
  const [dueDate, setDueDate] = useState("");
  const [projectId, setProjectId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [contactId, setContactId] = useState("");
  const [dealId, setDealId] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [tagSlugs, setTagSlugs] = useState<Set<string>>(() => new Set());
  const [tags, setTags] = useState<TaskTagOption[]>([]);

  const [body, setBody] = useState("");
  const [commentDomain, setCommentDomain] = useState<Domain>(defaultDomain);

  const loadRuntimes = useCallback(async () => {
    try {
      const res = await apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes");
      setRuntimes(res.runtimes || []);
    } catch {
      setRuntimes([]);
    }
  }, []);

  const loadTags = useCallback(async () => {
    try {
      const res = await apiGet<{ tags?: TaskTagOption[] }>("/cockpit/api/task-tags");
      setTags(res.tags ?? []);
    } catch {
      setTags([]);
    }
  }, []);

  useEffect(() => {
    if (mode === "task") {
      setError(null);
      setTitle("");
      setDesc("");
      setTaskDomain(defaultDomain);
      setCloseGate(false);
      setPriority(3);
      setDueDate("");
      setAssigneeKey(`user:${userId}`);
      setProjectId(related?.type === "project" ? related.id : "");
      setAccountId(related?.type === "account" ? related.id : "");
      setContactId(related?.type === "contact" ? related.id : "");
      setDealId(related?.type === "deal" ? related.id : "");
      setCampaignId(related?.type === "campaign" ? related.id : "");
      setTagSlugs(new Set());
      void loadRuntimes();
      void loadTags();
      if (related?.type === "project") {
        void cascadeFromProject(related.id, setAccountId, setDealId);
      }
    } else if (mode === "comment") {
      setError(null);
      setBody("");
      setCommentDomain(defaultDomain);
    }
  }, [mode, defaultDomain, userId, related, loadRuntimes, loadTags]);

  const assigneeOptions = useMemo(() => {
    return [
      { key: `user:${userId}`, label: "Me (the operator)" },
      ...runtimes.map((r) => ({
        key: `agent_runtime:${r.id}`,
        label: `${r.name} (${r.runtime})`,
      })),
    ];
  }, [userId, runtimes]);

  const relatedLabel =
    related?.label ||
    (related ? `${related.type} ${related.id.slice(0, 8)}…` : null);

  function toggleTag(slug: string) {
    setTagSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  async function onProjectChange(next: string) {
    setProjectId(next);
    if (!next) return;
    await cascadeFromProject(next, setAccountId, setDealId);
  }

  async function submitTask() {
    if (!title.trim()) return;
    if (!projectId.trim()) {
      setError("project is required");
      return;
    }
    const [kind, id] = assigneeKey.split(":") as [AssigneeType | "user", string];
    const assigneeType: AssigneeType =
      kind === "agent_runtime" ? "agent_runtime" : "user";
    const links: { link_type: string; link_id: string }[] = [];
    function addLink(type: string | undefined, linkId: string) {
      if (!type || !linkId) return;
      if (type === "project") return;
      if (links.some((l) => l.link_type === type && l.link_id === linkId)) return;
      links.push({ link_type: type, link_id: linkId });
    }
    addLink(related?.type, related?.id ?? "");
    addLink("account", accountId);
    addLink("contact", contactId);
    addLink("deal", dealId);
    addLink("campaign", campaignId);

    setBusy(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/tasks", "POST", {
        title: title.trim(),
        description: desc.trim() || undefined,
        assigneeType,
        assigneeId: id || userId,
        domain: taskDomain,
        projectId: projectId.trim(),
        humanApprovalToClose: closeGate,
        priority,
        dueDate: dueDate.trim() || null,
        tagSlugs: [...tagSlugs],
        links: links.length ? links : undefined,
        verifierType: verifierKey ? verifierKey.split(":")[0] : undefined,
        verifierId: verifierKey ? verifierKey.split(":")[1] : undefined,
        reviewerType: reviewerKey ? reviewerKey.split(":")[0] : undefined,
        reviewerId: reviewerKey ? reviewerKey.split(":")[1] : undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitComment() {
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/comments", "POST", {
        body: body.trim(),
        domain: commentDomain,
        related: related
          ? [{ type: related.type, id: related.id }]
          : undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        open={mode === "task"}
        title={relatedLabel ? `New task · ${relatedLabel}` : "New task"}
        size="wide"
        onClose={() => !busy && onClose()}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !title.trim() || !projectId.trim()}
              onClick={() => void submitTask()}
            >
              {busy ? "Creating…" : "Create in backlog"}
            </button>
          </>
        }
      >
        {error ? <div className="error">{error}</div> : null}
        {relatedLabel ? (
          <p className="task-desc" style={{ marginTop: 0 }}>
            Links to this {related?.type?.replace(/_/g, " ")}.
          </p>
        ) : null}
        <div className="form-field">
          <label htmlFor="qc-task-title">Title</label>
          <input
            id="qc-task-title"
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What needs doing?"
          />
        </div>
        <div className="form-field">
          <label htmlFor="qc-task-desc">Description</label>
          <textarea
            id="qc-task-desc"
            rows={5}
            value={desc}
            disabled={busy}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Optional context"
          />
        </div>
        <div className="form-row">
          <div className="form-field">
            <label htmlFor="qc-task-priority">Priority</label>
            <select
              id="qc-task-priority"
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
            <label htmlFor="qc-task-domain">Domain</label>
            <select
              id="qc-task-domain"
              value={taskDomain}
              disabled={busy}
              onChange={(e) => setTaskDomain(e.target.value as Domain)}
            >
              {activeDomainOptions().map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="form-field">
            <label htmlFor="qc-task-due">Due date</label>
            <input
              id="qc-task-due"
              type="date"
              value={dueDate}
              disabled={busy}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="qc-task-close-gate">Close gate</label>
            <label className="tb-check" htmlFor="qc-task-close-gate">
              <input
                id="qc-task-close-gate"
                type="checkbox"
                checked={closeGate}
                disabled={busy}
                onChange={(e) => setCloseGate(e.target.checked)}
              />
              Human approval to close
            </label>
          </div>
        </div>
        <EntitySelect
          label="Project"
          table="projects"
          valueKey="id"
          value={projectId}
          disabled={busy}
          inputId="qc-task-project"
          onChange={(v) => void onProjectChange(v)}
          hint="Required. Changing project also updates account + deal from that project."
        />
        <div className="form-field">
          <label htmlFor="qc-task-assignee">Assignee</label>
          <select
            id="qc-task-assignee"
            value={assigneeKey}
            disabled={busy}
            onChange={(e) => setAssigneeKey(e.target.value)}
          >
            {assigneeOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          {runtimes.length === 0 ? (
            <p className="task-desc" style={{ marginTop: "0.4rem" }}>
              No agent runtimes yet — add one under Settings → Agents.
            </p>
          ) : null}
        </div>
        <div className="form-field">
          <label htmlFor="qc-task-verifier">QA</label>
          <select
            id="qc-task-verifier"
            value={verifierKey}
            disabled={busy}
            onChange={(e) => setVerifierKey(e.target.value)}
          >
            <option value="">None</option>
            {assigneeOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="qc-task-reviewer">Reviewer</label>
          <select
            id="qc-task-reviewer"
            value={reviewerKey}
            disabled={busy}
            onChange={(e) => setReviewerKey(e.target.value)}
          >
            <option value="">None</option>
            {assigneeOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <EntitySelect
          label="Account"
          table="accounts"
          valueKey="id"
          value={accountId}
          disabled={busy}
          inputId="qc-task-account"
          onChange={setAccountId}
        />
        <EntitySelect
          label="Contact"
          table="contacts"
          valueKey="id"
          value={contactId}
          disabled={busy}
          inputId="qc-task-contact"
          onChange={setContactId}
        />
        <EntitySelect
          label="Deal"
          table="deals"
          valueKey="id"
          value={dealId}
          disabled={busy}
          inputId="qc-task-deal"
          onChange={setDealId}
        />
        <EntitySelect
          label="Campaign"
          table="campaigns"
          valueKey="id"
          value={campaignId}
          disabled={busy}
          inputId="qc-task-campaign"
          onChange={setCampaignId}
        />
        <div className="form-field">
          <span>Tags</span>
          {tags.length ? (
            <div className="tb-tag-grid">
              {tags.map((tag) => (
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
          ) : (
            <p className="hint">No tags defined.</p>
          )}
        </div>
      </Modal>

      <Modal
        open={mode === "comment"}
        title={relatedLabel ? `New comment · ${relatedLabel}` : "New comment"}
        onClose={() => !busy && onClose()}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !body.trim()}
              onClick={() => void submitComment()}
            >
              {busy ? "Posting…" : "Post comment"}
            </button>
          </>
        }
      >
        {error ? <div className="error">{error}</div> : null}
        {relatedLabel ? (
          <p className="task-desc" style={{ marginTop: 0 }}>
            Lands in the agent loop, linked to this{" "}
            {related?.type?.replace(/_/g, " ")}.
          </p>
        ) : null}
        <div className="form-field">
          <label htmlFor="qc-comment-body">Note</label>
          <textarea
            id="qc-comment-body"
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Note for agents / yourself"
          />
        </div>
        <div className="form-field">
          <label htmlFor="qc-comment-domain">Domain</label>
          <select
            id="qc-comment-domain"
            value={commentDomain}
            onChange={(e) => setCommentDomain(e.target.value as Domain)}
          >
            {activeDomainOptions().map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
      </Modal>
    </>
  );
}
