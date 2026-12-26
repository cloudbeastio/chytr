"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet } from "@/lib/api/client";

type RelatedTask = {
  id: string;
  short_id: string | null;
  title: string;
  status: string | null;
  mention_status: string;
};

type RelatedNamed = {
  id: string;
  name: string;
};

type Payload = {
  tasks?: RelatedTask[];
  contacts?: RelatedNamed[];
  accounts?: RelatedNamed[];
  projects?: RelatedNamed[];
};

const EMPTY: Required<Payload> = {
  tasks: [],
  contacts: [],
  accounts: [],
  projects: [],
};

function Section({
  label,
  icon,
  emptyLabel,
  rows,
  onOpen,
  renderLabel,
  renderSub,
}: {
  label: string;
  icon: string;
  emptyLabel: string;
  rows: Array<{ id: string }>;
  onOpen: (id: string) => void;
  renderLabel: (row: { id: string }) => string;
  renderSub?: (row: { id: string }) => string | null;
}) {
  return (
    <div className="tb-sect">
      <h4>
        {label}
        {rows.length ? ` (${rows.length})` : ""}
      </h4>
      {rows.length === 0 ? (
        <p className="tb-hint">{emptyLabel}</p>
      ) : (
        <div className="tb-links">
          {rows.map((r) => {
            const sub = renderSub?.(r);
            return (
              <button
                key={r.id}
                type="button"
                className="tb-lrow"
                onClick={() => onOpen(r.id)}
              >
                <span
                  className="tb-ic"
                  style={{
                    background: "var(--accent-dim)",
                    color: "var(--accent)",
                    border: "1px solid var(--accent)",
                  }}
                >
                  {icon}
                </span>
                <span>
                  <span className="tb-lt">{renderLabel(r)}</span>
                  {sub ? <span className="tb-ln">{sub}</span> : null}
                </span>
                <span className="tb-arw">→</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * All related items for one activity — tasks, contacts, accounts, projects —
 * rendered as four sections each with its own empty state. Companion to
 * TaskActivities.tsx (the reverse direction: a task's linked activities).
 */
export function ActivityRelated({ activityId }: { activityId: string }) {
  const entityDrawer = useEntityDrawerOptional();
  const [data, setData] = useState<Required<Payload>>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<Payload>(
        `/cockpit/api/activities/${encodeURIComponent(activityId)}/related`,
      );
      setData({
        tasks: res.tasks || [],
        contacts: res.contacts || [],
        accounts: res.accounts || [],
        projects: res.projects || [],
      });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [activityId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return <p className="tb-hint">Loading related items…</p>;
  }
  if (error) {
    return <div className="error">{error}</div>;
  }

  return (
    <>
      <Section
        label="Tasks"
        icon="Ta"
        emptyLabel="No tasks linked yet."
        rows={data.tasks}
        onOpen={(id) => entityDrawer?.openEntity("tasks", id)}
        renderLabel={(r) => {
          const t = r as RelatedTask;
          return t.short_id ? `${t.short_id} — ${t.title}` : t.title;
        }}
        renderSub={(r) => {
          const t = r as RelatedTask;
          const parts = [t.status].filter(Boolean) as string[];
          if (t.mention_status !== "observed") parts.push(t.mention_status);
          return parts.length ? parts.join(" · ") : null;
        }}
      />
      <Section
        label="Contacts"
        icon="Co"
        emptyLabel="No contacts linked yet."
        rows={data.contacts}
        onOpen={(id) => entityDrawer?.openEntity("contacts", id)}
        renderLabel={(r) => (r as RelatedNamed).name}
      />
      <Section
        label="Accounts"
        icon="Ac"
        emptyLabel="No accounts linked yet."
        rows={data.accounts}
        onOpen={(id) => entityDrawer?.openEntity("accounts", id)}
        renderLabel={(r) => (r as RelatedNamed).name}
      />
      <Section
        label="Projects"
        icon="Pr"
        emptyLabel="No projects linked yet."
        rows={data.projects}
        onOpen={(id) => entityDrawer?.openEntity("projects", id)}
        renderLabel={(r) => (r as RelatedNamed).name}
      />
    </>
  );
}
