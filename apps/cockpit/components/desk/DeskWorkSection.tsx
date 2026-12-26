"use client";

import Link from "next/link";
import { EntityRef } from "@/components/EntityRef";
import {
  parseExecSummariesPayload,
  type ExecSummary,
} from "@/lib/execution/types";

type HandoffRow = {
  task_id?: string;
  other_desk?: { id?: string; name?: string } | "restricted" | null;
  age?: number;
  impact?: string;
  next_actor?: { label?: string } | null;
};

export type DeskWorkPayload = {
  found?: boolean;
  owned_here?: unknown;
  waiting_on_others?: HandoffRow[];
  owed_to_others?: HandoffRow[];
  scheduled_next?: Array<{
    task_id?: string;
    title?: string;
    status?: string;
    due_date?: string;
  }>;
  next_cursor?: string | null;
  unavailable?: string[];
};

type Props = {
  deskId: string;
  data: DeskWorkPayload | null;
  loading: boolean;
  error: string | null;
  onLoadMore?: () => void;
};

function otherDeskLabel(other: HandoffRow["other_desk"]): string {
  if (other === "restricted") return "Restricted desk";
  if (other && typeof other === "object" && other.name) return other.name;
  return "Other desk";
}

function HandoffList({
  title,
  rows,
}: {
  title: string;
  rows: HandoffRow[];
}) {
  if (!rows.length) {
    return (
      <p className="task-desc related-list-empty">
        No {title.toLowerCase()} handoffs.
      </p>
    );
  }
  return (
    <ul className="drawer-activity">
      {rows.map((row) => {
        const tid = typeof row.task_id === "string" ? row.task_id : "";
        const days =
          typeof row.age === "number"
            ? `${Math.max(0, Math.floor(row.age / 86400))}d`
            : null;
        return (
          <li key={tid || title}>
            {tid ? (
              <EntityRef table="tasks" id={tid} noGlyph />
            ) : (
              "Task"
            )}
            {" · "}
            {otherDeskLabel(row.other_desk)}
            {days ? ` · ${days}` : ""}
            {row.next_actor?.label ? ` · ${row.next_actor.label}` : ""}
          </li>
        );
      })}
    </ul>
  );
}

function OwnedList({ summaries }: { summaries: ExecSummary[] }) {
  if (!summaries.length) {
    return (
      <p className="task-desc related-list-empty">No open work owned here.</p>
    );
  }
  return (
    <ul className="drawer-activity">
      {summaries.map((s) => (
        <li key={s.task_id}>
          <Link href={`/tasks?open=tasks:${s.task_id}`}>
            {s.short_id ? `${s.short_id} · ` : ""}
            {s.title}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function DeskWorkSection({
  deskId,
  data,
  loading,
  error,
  onLoadMore,
}: Props) {
  if (loading && !data) {
    return <p className="task-desc">Loading work…</p>;
  }
  if (error) return <div className="error">{error}</div>;
  if (data?.unavailable?.includes("desk_page_read")) {
    return (
      <p className="muted task-desc">Work section unavailable (desk read missing).</p>
    );
  }
  if (!data) {
    return <p className="task-desc related-list-empty">No work data yet.</p>;
  }
  if (data.found === false) {
    return <p className="task-desc">This desk is not visible to you.</p>;
  }

  const owned =
    parseExecSummariesPayload({
      summaries: data.owned_here ?? [],
    })?.summaries ?? [];

  return (
    <section className="desk-page-section">
      <div className="desk-page-section-head">
        <h2 className="project-work-section-title">Owned here</h2>
        <Link href={`/tasks?project=${encodeURIComponent(deskId)}`}>
          Open board filtered to desk
        </Link>
      </div>
      <OwnedList summaries={owned} />

      <h3 className="project-work-section-title">Waiting on others</h3>
      <HandoffList title="Waiting" rows={data.waiting_on_others ?? []} />

      <h3 className="project-work-section-title">Owed to others</h3>
      <HandoffList title="Owed" rows={data.owed_to_others ?? []} />

      <h3 className="project-work-section-title">Scheduled next</h3>
      {(data.scheduled_next ?? []).length ? (
        <ul className="drawer-activity">
          {(data.scheduled_next ?? []).map((row) => (
            <li key={row.task_id}>
              {row.title ?? "Scheduled task"}
              {row.due_date ? ` · ${row.due_date}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="task-desc related-list-empty">No upcoming scheduled runs.</p>
      )}

      {data.next_cursor && onLoadMore ? (
        <p className="task-desc">
          <button type="button" className="btn btn-secondary" onClick={onLoadMore}>
            Load more owned work
          </button>
        </p>
      ) : null}
    </section>
  );
}