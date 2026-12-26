"use client";

// Proposed task card: Create / Edit / Dismiss (T####### item 13, design §5.2).
// Create runs under the signed-in user on the server; the task lands in
// Backlog, owned by the person who clicked.

import { useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { createProposal, dismissProposal, patchProposal } from "@/lib/goose/client";
import type { GooseProposalCard } from "@/lib/goose/contracts";

type Local = {
  status: GooseProposalCard["status"];
  task: { id: string; short_id: string } | null;
  linksDropped: number;
  title: string;
  description: string;
};

const initial = (p: GooseProposalCard): Local => ({
  status: p.status,
  task: p.created_task ?? null,
  linksDropped: p.links_dropped ?? 0,
  title: p.title,
  description: p.description,
});

export function ProposalCard(props: {
  proposal: GooseProposalCard;
  onOpenThread?(threadId: string): void;
}) {
  // Keyed by id: a different proposal in the same slot starts clean.
  return <ProposalCardBody key={props.proposal.proposal_id} {...props} />;
}

function ProposalCardBody(props: {
  proposal: GooseProposalCard;
  onOpenThread?(threadId: string): void;
}) {
  const { proposal } = props;
  const drawer = useEntityDrawerOptional();
  const [local, setLocal] = useState<Local>(() => initial(proposal));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const edited = local.title !== proposal.title || local.description !== proposal.description;
  const titleOk = local.title.trim() !== "";

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const edits = () => ({ title: local.title.trim(), description: local.description });

  const create = () =>
    run(async () => {
      const r = await createProposal(proposal.proposal_id, edited ? edits() : undefined);
      setEditing(false);
      setLocal((l) => ({ ...l, status: "created", task: r.task, linksDropped: r.links_dropped }));
    });

  const toggleEdit = () => {
    if (!editing) {
      setEditing(true);
      return;
    }
    if (!edited) {
      setEditing(false);
      return;
    }
    void run(async () => {
      await patchProposal(proposal.proposal_id, edits());
      setEditing(false);
    });
  };

  const dismiss = () =>
    run(async () => {
      await dismissProposal(proposal.proposal_id);
      setEditing(false);
      setLocal((l) => ({ ...l, status: "dismissed" }));
    });

  const linked = proposal.links.map((l) => l.label ?? l.link_type).join(", ");
  const task = local.task;

  return (
    <div className="goose-card goose-card-proposal">
      <div className="goose-card-kicker">Proposed task</div>
      {editing ? (
        <>
          <input
            className="goose-card-input"
            aria-label="Task title"
            maxLength={200}
            value={local.title}
            onChange={(e) => setLocal((l) => ({ ...l, title: e.target.value }))}
          />
          <textarea
            className="goose-card-input"
            aria-label="Task description"
            rows={4}
            value={local.description}
            onChange={(e) => setLocal((l) => ({ ...l, description: e.target.value }))}
          />
        </>
      ) : (
        <>
          <div className="goose-card-title">{local.title}</div>
          {local.description ? <div className="goose-card-body">{local.description}</div> : null}
        </>
      )}
      <div className="goose-card-foot">
        {linked ? `Linked to ${linked} · ` : ""}
        {proposal.project_label ? `${proposal.project_label} · ` : ""}
        lands in Backlog
        {local.linksDropped > 0
          ? ` · ${local.linksDropped} link${local.linksDropped === 1 ? "" : "s"} dropped (not visible to you)`
          : ""}
      </div>
      {local.status === "proposed" ? (
        <div className="goose-card-actions">
          <button
            type="button"
            className="goose-btn goose-btn-primary"
            disabled={busy || !titleOk}
            onClick={() => void create()}
          >
            Create
          </button>
          <button
            type="button"
            className="goose-btn"
            disabled={busy || (editing && !titleOk)}
            onClick={toggleEdit}
          >
            {editing ? "Done editing" : "Edit"}
          </button>
          {proposal.source_thread_id && props.onOpenThread ? (
            <button
              type="button"
              className="goose-btn"
              disabled={busy}
              onClick={() => props.onOpenThread?.(proposal.source_thread_id as string)}
            >
              Open thread
            </button>
          ) : null}
          <button
            type="button"
            className="goose-btn goose-btn-quiet"
            disabled={busy}
            onClick={() => void dismiss()}
          >
            Dismiss
          </button>
        </div>
      ) : local.status === "created" ? (
        <div className="goose-card-done">
          Created {task?.short_id ?? "task"} in Backlog
          {task && drawer ? (
            <>
              {" · "}
              <button
                type="button"
                className="goose-msg-link"
                onClick={() => drawer.openEntity("tasks", task.id)}
              >
                Open
              </button>
            </>
          ) : null}
        </div>
      ) : (
        <div className="goose-card-done">Dismissed</div>
      )}
      {error ? (
        <div className="goose-bar-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
