"use client";

// "Show me…" result list (T####### item 12, design §5.2). The server
// re-validates the payload and queries under the signed-in user; this only
// renders what comes back. A row opens the record drawer.

import { useEffect, useState } from "react";
import { canOpenEntityTable, useEntityDrawerOptional } from "@/components/EntityDrawer";
import { runShow, type GooseShowResult } from "@/lib/goose/client";
import type { GooseShowPayload } from "@/lib/goose/contracts";

const FIRST = 25;

function cellText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => cellText(x)).join(", ");
  const s = JSON.stringify(v) ?? "";
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

type State =
  | { for: string; status: "ok"; result: GooseShowResult }
  | { for: string; status: "error"; error: string };

export function ShowList(props: { payload: GooseShowPayload }) {
  const { payload } = props;
  const drawer = useEntityDrawerOptional();
  const sig = JSON.stringify(payload);
  const [state, setState] = useState<State | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    runShow(JSON.parse(sig) as GooseShowPayload)
      .then((result) => {
        if (!cancelled) setState({ for: sig, status: "ok", result });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setState({ for: sig, status: "error", error: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sig]);

  const current = state && state.for === sig ? state : null;
  const title = payload.title ?? payload.key.charAt(0).toUpperCase() + payload.key.slice(1);

  if (!current) {
    return (
      <div className="goose-card goose-card-show">
        <div className="goose-card-title">{title}</div>
        <div className="goose-card-done">Loading…</div>
      </div>
    );
  }
  if (current.status === "error") {
    return (
      <div className="goose-card goose-card-show">
        <div className="goose-card-title">{title}</div>
        <div className="goose-bar-error" role="alert">
          {current.error}
        </div>
      </div>
    );
  }

  const { rows } = current.result;
  const columns = current.result.columns
    .map((c) => (typeof c === "string" ? { key: c, label: undefined } : c))
    .filter((c) => c.key !== "id")
    .map((c) => ({ key: c.key, label: c.label ?? c.key.replace(/_/g, " ") }));
  const visible = showAll ? rows : rows.slice(0, FIRST);
  const canOpen = drawer !== null && canOpenEntityTable(payload.key);

  return (
    <div className="goose-card goose-card-show">
      <div className="goose-card-title">
        {title}
        <span className="goose-card-count">{rows.length}</span>
      </div>
      {rows.length === 0 ? (
        <div className="goose-card-done">No matching records.</div>
      ) : (
        <div className="goose-show-scroll">
          <table className="goose-show-table">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, i) => {
                const id = typeof row.id === "string" ? row.id : null;
                const open = id && canOpen ? () => drawer?.openEntity(payload.key, id) : null;
                return (
                  <tr
                    key={id ?? i}
                    role={open ? "button" : undefined}
                    tabIndex={open ? 0 : undefined}
                    onClick={open ?? undefined}
                    onKeyDown={
                      open
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              open();
                            }
                          }
                        : undefined
                    }
                  >
                    {columns.map((c) => (
                      <td key={c.key}>{cellText(row[c.key])}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!showAll && rows.length > FIRST ? (
        <div className="goose-card-actions">
          <button type="button" className="goose-btn" onClick={() => setShowAll(true)}>
            Show all {rows.length}
          </button>
        </div>
      ) : null}
    </div>
  );
}
