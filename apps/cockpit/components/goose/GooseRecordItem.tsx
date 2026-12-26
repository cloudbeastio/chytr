"use client";

// The "Goose" item in the record drawer, next to Related (T####### item 7,
// design §7.10): what is waiting on this record, the last few turns about
// it, and a way into the chat. Only the signed-in person's own history.

import { useEffect, useMemo, useState } from "react";
import { fetchStream, messageText, rowToUIMessage } from "@/lib/goose/client";
import type { GooseContextRef } from "@/lib/goose/contracts";
import { useGooseOptional } from "./GooseProvider";
import { useGooseFlag } from "./useGooseFlags";

type Line = { id: string; who: string; text: string };

export function GooseRecordItem(props: { table: string; id: string; label?: string }) {
  const { table, id, label } = props;
  const goose = useGooseOptional();
  const enabled = Boolean(goose?.enabled);
  const flag = useGooseFlag(table, id, enabled);
  const key = `${table}:${id}`;
  const [state, setState] = useState<{ for: string; lines: Line[] } | null>(null);
  const context = useMemo<GooseContextRef>(
    () => ({ kind: "record", table, id, label }),
    [table, id, label],
  );

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchStream({ scope: "record", context: { kind: "record", table, id } })
      .then((res) => {
        if (cancelled) return;
        const lines = res.messages
          .filter((m) => m.role !== "system")
          .slice(-3)
          .map((row) => {
            const text = messageText(rowToUIMessage(row)).replace(/\s+/g, " ").trim();
            return {
              id: row.id,
              who: row.role === "user" ? "You" : "Goose",
              text: text.length > 140 ? `${text.slice(0, 139)}…` : text,
            };
          })
          .filter((l) => l.text !== "");
        setState({ for: `${table}:${id}`, lines });
      })
      .catch(() => {
        if (!cancelled) setState({ for: `${table}:${id}`, lines: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, table, id]);

  if (!goose || !goose.enabled) return null;
  const lines = state && state.for === key ? state.lines : null;

  return (
    <section className="goose-record-item" aria-label="Goose">
      <div className="goose-record-head">
        <span className="goose-sheet-title">Goose</span>
        {flag && flag.needs_input > 0 ? (
          <span className="goose-chip goose-chip-warn">{flag.needs_input} need input</span>
        ) : null}
        {flag && flag.failed > 0 ? (
          <span className="goose-chip goose-chip-crit">{flag.failed} failed</span>
        ) : null}
        {flag && flag.stalled > 0 ? (
          <span className="goose-chip goose-chip-warn">{flag.stalled} stalled</span>
        ) : null}
        {flag && flag.proposals_open > 0 ? (
          <span className="goose-chip">
            {flag.proposals_open} proposed task{flag.proposals_open === 1 ? "" : "s"}
          </span>
        ) : null}
        <button
          type="button"
          className="goose-btn"
          onClick={() => goose.setMode("drawer", context, "open")}
        >
          Open chat
        </button>
      </div>
      {lines === null ? (
        <p className="goose-sheet-empty">Loading…</p>
      ) : lines.length === 0 ? (
        <p className="goose-sheet-empty">No Goose history on this record yet.</p>
      ) : (
        <ul className="goose-record-list">
          {lines.map((l) => (
            <li key={l.id}>
              <span className="goose-record-who">{l.who}</span>
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
