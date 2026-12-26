"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { timeAgo } from "@/lib/workItems";

type MessagingHealth = {
  unacked_minutes_threshold?: number | null;
  unacked_by_runtime?: {
    runtime_id: string;
    runtime_name: string | null;
    unacked: number;
    oldest_minutes: number | null;
  }[];
  queued?: number | null;
  escalated?: number | null;
  messenger?: {
    hosts?: {
      host: string;
      logged_in: boolean | null;
      wrapper_ok: boolean | null;
      checked_at: string | null;
      stale: boolean | null;
    }[];
    failures_24h?: number | null;
    delivered_24h?: number | null;
  };
  by_channel_24h?: {
    piggyback?: number | null;
    messenger?: number | null;
    fresh_run?: number | null;
  };
};

type Kind = "good" | "warn" | "crit";

function Tile({
  n,
  label,
  kind,
}: {
  n: string | number;
  label: string;
  kind?: Kind;
}) {
  return (
    <div className="tile">
      <div className={`n ${kind || ""}`}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

export function MessagingHealthTile() {
  const [d, setD] = useState<MessagingHealth | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        messaging_health: MessagingHealth | null;
        forbidden?: boolean;
      }>("/cockpit/api/messaging-health");
      setForbidden(!!res.forbidden);
      setD(res.messaging_health || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (forbidden) {
    return (
      <div className="panel-head" style={{ marginTop: "1.25rem" }}>
        <div>
          <h2>Messaging</h2>
          <p>Not available for this user.</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="panel-head" style={{ marginTop: "1.25rem" }}>
        <div>
          <h2>Messaging</h2>
          <p>Could not read the monitor: {error}</p>
        </div>
      </div>
    );
  }

  if (!d) return null;

  const threshold = d.unacked_minutes_threshold ?? 0;
  const unacked = d.unacked_by_runtime ?? [];
  const hosts = d.messenger?.hosts ?? [];
  const failures = d.messenger?.failures_24h ?? 0;
  const ch = d.by_channel_24h ?? {};

  // T#######: .panel-head is a wrapping flex row meant for the heading only. With the
  // stat cards inside it they were laid out as flex items and drifted up into the
  // Permissions row above. Heading stays in .panel-head; cards and tables are block
  // siblings inside one Messaging section.
  return (
    <section data-testid="messaging-health" style={{ marginTop: "1.25rem" }}>
      <div className="panel-head">
        <div>
          <h2>Messaging</h2>
          <p>
            Unacked messages, escalations, messenger login state and delivery
            channels.
          </p>
        </div>
      </div>

      <div className="tiles" data-testid="messaging-health-tiles">
        <Tile
          n={unacked.reduce((a, r) => a + (r.unacked || 0), 0)}
          label={`unacked > ${threshold} min`}
          kind={unacked.length ? "warn" : "good"}
        />
        <Tile n={d.queued ?? 0} label="queued" />
        <Tile
          n={d.escalated ?? 0}
          label="escalated"
          kind={(d.escalated ?? 0) > 0 ? "warn" : "good"}
        />
        <Tile
          n={failures}
          label="messenger failures (24h)"
          kind={failures > 0 ? "crit" : "good"}
        />
        <Tile n={ch.piggyback ?? 0} label="piggyback (24h)" />
        <Tile n={ch.messenger ?? 0} label="messenger (24h)" />
        <Tile n={ch.fresh_run ?? 0} label="fresh run (24h)" />
      </div>

      <div className="subhead">
        Unacked by runtime <span>older than {threshold} min</span>
      </div>
      {unacked.length === 0 ? (
        <p className="empty">None</p>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Runtime</th>
              <th>Unacked</th>
              <th>Oldest (min)</th>
            </tr>
          </thead>
          <tbody>
            {unacked.map((r) => (
              <tr key={r.runtime_id}>
                <td>{r.runtime_name ?? r.runtime_id}</td>
                <td>{r.unacked}</td>
                <td>{r.oldest_minutes ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="subhead">
        Messenger hosts <span>login state</span>
      </div>
      {hosts.length === 0 ? (
        <p className="empty">No messenger has reported yet</p>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Host</th>
              <th>Logged in</th>
              <th>Wrapper</th>
              <th>Checked</th>
            </tr>
          </thead>
          <tbody>
            {hosts.map((h) => {
              const bad =
                h.logged_in === false || h.wrapper_ok === false || !!h.stale;
              return (
                <tr key={h.host}>
                  <td>{h.host}</td>
                  <td>
                    <span
                      className={`chip ${h.logged_in === false ? "chip-crit" : "chip-ok"}`}
                    >
                      {h.logged_in === false ? "Logged out" : "Logged in"}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`chip ${h.wrapper_ok === false ? "chip-crit" : "chip-ok"}`}
                    >
                      {h.wrapper_ok === false ? "Wrapper down" : "OK"}
                    </span>
                  </td>
                  <td>
                    <span className={bad && h.stale ? "chip chip-crit" : ""}>
                      {h.checked_at ? timeAgo(h.checked_at) : "—"}
                      {h.stale ? " · stale" : ""}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
