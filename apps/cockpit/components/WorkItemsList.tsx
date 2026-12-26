"use client";

import { Fragment } from "react";
import { useEntityDrawer } from "@/components/EntityDrawer";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { agentChipClass, agentChipLabel } from "@/lib/githubAgent";
import {
  isLive,
  itemBranches,
  statusChipClass,
  timeAgo,
  type WorkItem,
} from "@/lib/workItems";
import { shortIdLabel } from "@/lib/shortId";

type Props = {
  items: WorkItem[];
  emptyMessage?: string;
  /** Optional row id to highlight (deep-link). */
  highlightId?: string | null;
  /** Compact nested under a PR row — slightly tighter padding. */
  compact?: boolean;
};

/**
 * Work-item ledger table (same shape as Work Items page).
 * Parent owns fetch/filter; this is presentational.
 * Name, row click, and Open all call the EntityDrawer (work_items).
 */
export function WorkItemsList({
  items,
  emptyMessage = "No work items.",
  highlightId = null,
  compact: _compact = false,
}: Props) {
  const drawer = useEntityDrawer();

  function openItem(id: string) {
    drawer.openEntity("work_items", id);
  }

  if (items.length === 0) {
    return <div className="empty">{emptyMessage}</div>;
  }

  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Status</th>
            <th>Name / Ref</th>
            <th>Agent / Session</th>
            <th>Repos · Branches</th>
            <th>Heartbeat</th>
            <th>Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const live = isLive(item);
            const branches = itemBranches(item);
            const highlighted = item.id === highlightId;
            const sid = shortIdLabel(item.short_id);
            return (
              <Fragment key={item.id}>
                <tr
                  id={`wi-${item.id}`}
                  className={
                    highlighted ? "row-clickable row-highlight" : "row-clickable"
                  }
                  onClick={() => openItem(item.id)}
                >
                  <td>
                    <span className={`chip ${statusChipClass(item.status)}`}>
                      {item.status}
                    </span>
                    {live ? (
                      <span
                        className="chip chip-ok"
                        title="lease live"
                        style={{ marginLeft: 4 }}
                      >
                        ● live
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <NameButton
                      onOpen={() => openItem(item.id)}
                      title={item.ref}
                    >
                      {sid ? (
                        <>
                          <span
                            className="mono"
                            style={{ opacity: 0.7, marginRight: 6 }}
                          >
                            {sid}
                          </span>
                          {item.kind}
                        </>
                      ) : (
                        item.kind
                      )}
                    </NameButton>
                    <div
                      className="mono"
                      style={{ opacity: 0.7, fontSize: "0.85em" }}
                    >
                      {item.ref}
                    </div>
                  </td>
                  <td>
                    {item.session_kind ? (
                      <span
                        className={`chip ${agentChipClass(item.session_kind)}`}
                      >
                        {agentChipLabel(item.session_kind)}
                      </span>
                    ) : (
                      <span className="chip chip-off">
                        {item.claimed_by ? "agent" : "—"}
                      </span>
                    )}
                    {item.session_url ? (
                      <a
                        href={item.session_url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ marginLeft: 6 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        open session
                      </a>
                    ) : null}
                  </td>
                  <td>
                    {branches.length === 0 ? (
                      <span style={{ opacity: 0.5 }}>—</span>
                    ) : (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 2,
                        }}
                      >
                        {branches.map((b, i) => (
                          <span
                            key={`${item.id}-${i}`}
                            className="mono"
                            style={{ fontSize: "0.85em" }}
                          >
                            {b.repo_full_name ? `${b.repo_full_name} · ` : ""}
                            {b.branch}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>{timeAgo(item.last_heartbeat_at)}</td>
                  <td>{timeAgo(item.updated_at)}</td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openItem(item.id)}
                      more={
                        item.session_url
                          ? [
                              {
                                label: "Open session",
                                onClick: () => {
                                  window.open(
                                    item.session_url!,
                                    "_blank",
                                    "noopener,noreferrer",
                                  );
                                },
                              },
                            ]
                          : []
                      }
                    />
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
