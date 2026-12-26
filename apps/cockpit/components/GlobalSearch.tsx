"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet } from "@/lib/api/client";
import { parseDeepLinkParam } from "@/lib/deepLink";
import { looksLikeShortId } from "@/lib/shortId";

/**
 * Global top-bar search (T#######, superseding the old `ShortIdLookup` —
 * the operator: "the search in the top is not working"). Two things changed from the
 * old box:
 *
 * 1. It now searches by task short id, task TITLE, and account/contact/deal
 *    NAME, not only a short id — the old box's docstring called this
 *    "deliberately NOT a general search box"; the operator's 2026-09-26 report is the
 *    newer instruction and supersedes that design choice.
 * 2. A result opens the shared entity drawer directly via `openEntity()` —
 *    no navigation, no dead `?open=`/`?item=` param that nothing reads (that
 *    was the other half of "not working": see `/cockpit/api/global-search`
 *    for the full root-cause note).
 *
 * A short-id token still jumps straight to its record on Enter (no dropdown
 * needed — it's an exact match), preserving the old box's fast path.
 * Anything else debounces into `/cockpit/api/global-search` and shows a
 * grouped results list; clicking (or arrowing + Enter) opens that record.
 */
type ResultItem = {
  id: string;
  label: string;
  secondary: string | null;
  href: string;
};
type Group = { kind: string; label: string; items: ResultItem[] };

type SearchState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "results"; groups: Group[] }
  | { kind: "empty" }
  | { kind: "error" };

const DEBOUNCE_MS = 220;

/** Every result's `href` already carries `?open=<table>:<id>` (built
 * server-side by `deepLinkPath`) — reuse the SAME parser the drawer's own
 * URL sync uses, rather than re-deriving the table from the group's `kind`
 * (which would guess wrong for the `short_id` group: it can name either a
 * task or a work item). */
function tableFromHref(href: string): string | null {
  const qIdx = href.indexOf("?");
  if (qIdx < 0) return null;
  const parsed = parseDeepLinkParam(new URLSearchParams(href.slice(qIdx + 1)));
  return parsed?.table ?? null;
}

export function GlobalSearch() {
  const drawer = useEntityDrawerOptional();
  const router = useRouter();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SearchState>({ kind: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq = useRef(0);

  const runSearch = useCallback(async (q: string) => {
    const seq = ++requestSeq.current;
    setState({ kind: "loading" });
    try {
      const res = await apiGet<{ groups: Group[] }>(
        `/cockpit/api/global-search?q=${encodeURIComponent(q)}`,
      );
      if (seq !== requestSeq.current) return; // stale response, a newer query is in flight
      const groups = res.groups || [];
      setState(groups.length ? { kind: "results", groups } : { kind: "empty" });
    } catch {
      if (seq !== requestSeq.current) return;
      setState({ kind: "error" });
    }
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = value.trim();
    if (q.length < 2) {
      setState({ kind: "idle" });
      return;
    }
    debounceRef.current = setTimeout(() => void runSearch(q), DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value, runSearch]);

  const openResult = useCallback(
    (id: string, href: string) => {
      const table = tableFromHref(href);
      if (table) {
        drawer?.openEntity(table, id);
      } else {
        // "Pages" results (T#######) carry a plain route, not an `?open=`
        // deep link — navigate instead of opening the drawer.
        router.push(href);
      }
      setOpen(false);
      setValue("");
      setState({ kind: "idle" });
      inputRef.current?.blur();
    },
    [drawer, router],
  );

  // Fast path: a short id jumps straight to its record on Enter, same as the
  // old ShortIdLookup, without waiting on the debounced general search.
  const submit = useCallback(async () => {
    const q = value.trim();
    if (!q) return;
    if (looksLikeShortId(q)) {
      try {
        const res = await apiGet<{
          match: { id: string; href: string } | null;
        }>(`/cockpit/api/short-id?q=${encodeURIComponent(q)}`);
        if (res.match) {
          openResult(res.match.id, res.match.href);
          return;
        }
      } catch {
        // fall through to the general search below
      }
    }
    void runSearch(q);
    setOpen(true);
  }, [value, openResult, runSearch]);

  const showDropdown =
    open &&
    value.trim().length >= 2 &&
    (state.kind === "loading" ||
      state.kind === "results" ||
      state.kind === "empty" ||
      state.kind === "error");

  return (
    <div className="global-search" style={{ position: "relative" }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        style={{ display: "flex", alignItems: "center", gap: 4 }}
      >
        <label htmlFor="global-search-input" className="sr-only" style={SR_ONLY}>
          Search tasks, accounts, contacts, deals — or type a short id
        </label>
        <input
          id="global-search-input"
          ref={inputRef}
          type="search"
          inputMode="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search or T123 / W45"
          aria-label="Search tasks, accounts, contacts, deals — or type a short id"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // Let a click on a result register before the dropdown unmounts.
            setTimeout(() => setOpen(false), 150);
          }}
          style={{
            width: "13rem",
            minWidth: 0,
            padding: "3px 6px",
            fontSize: "0.8rem",
            borderRadius: 6,
            border: "1px solid var(--border, rgba(128,128,128,0.35))",
            background: "transparent",
            color: "inherit",
          }}
        />
      </form>
      {showDropdown ? (
        <div
          className="global-search-results"
          style={{
            // Horizontal anchor lives in globals.css (.global-search-results):
            // right-aligned in the legacy shell, left-aligned under the New
            // UI so the panel opens over the page, not over the sidebar.
            position: "absolute",
            top: "100%",
            marginTop: 4,
            width: "min(20rem, calc(100vw - 2rem))",
            maxHeight: "24rem",
            overflowY: "auto",
            background: "var(--panel-bg, #12131a)",
            border: "1px solid var(--border, rgba(128,128,128,0.35))",
            borderRadius: 8,
            boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
            zIndex: 50,
            fontSize: "0.85rem",
          }}
        >
          {state.kind === "loading" ? (
            <div style={{ padding: "0.5rem 0.75rem", opacity: 0.7 }}>Searching…</div>
          ) : state.kind === "error" ? (
            <div style={{ padding: "0.5rem 0.75rem", opacity: 0.7 }}>Search failed</div>
          ) : state.kind === "empty" ? (
            <div style={{ padding: "0.5rem 0.75rem", opacity: 0.7 }}>No matches</div>
          ) : state.kind === "results" ? (
            state.groups.map((g) => (
              <div key={g.kind}>
                <div
                  style={{
                    padding: "0.35rem 0.75rem",
                    opacity: 0.6,
                    fontSize: "0.7rem",
                    textTransform: "uppercase",
                    letterSpacing: "0.04em",
                  }}
                >
                  {g.label}
                </div>
                {g.items.map((item) => (
                  <button
                    key={`${g.kind}:${item.id}`}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => openResult(item.id, item.href)}
                    style={{
                      display: "block",
                      width: "100%",
                      textAlign: "left",
                      padding: "0.4rem 0.75rem",
                      background: "none",
                      border: "none",
                      color: "inherit",
                      cursor: "pointer",
                      font: "inherit",
                    }}
                  >
                    <div>{item.label}</div>
                    {item.secondary ? (
                      <div style={{ opacity: 0.6, fontSize: "0.75rem" }}>
                        {item.secondary}
                      </div>
                    ) : null}
                  </button>
                ))}
              </div>
            ))
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const SR_ONLY: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};
