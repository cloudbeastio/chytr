"use client";

// History is one filter, not a thread picker (T#######, design §7.1):
// This record / All, plus search.

import { useEffect, useRef, useState } from "react";

export function HistoryFilter(props: {
  scope: "record" | "all";
  onScope(s: "record" | "all"): void;
  query: string;
  onQuery(q: string): void;
  recordLabel?: string;
  /** A page has no record: only search is shown. */
  hideScope?: boolean;
}) {
  const { query, onQuery } = props;
  const [searching, setSearching] = useState(query !== "");
  const [text, setText] = useState(query);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function change(next: string) {
    setText(next);
    if (timer.current) clearTimeout(timer.current);
    const q = next.trim();
    if (!q) {
      onQuery("");
      return;
    }
    timer.current = setTimeout(() => onQuery(q), 300);
  }

  function toggleSearch() {
    if (searching) {
      if (timer.current) clearTimeout(timer.current);
      setText("");
      onQuery("");
      setSearching(false);
    } else {
      setSearching(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  return (
    <div className="goose-sheet-filter">
      {props.hideScope ? null : (
        <div role="group" aria-label="History" className="goose-seg">
          <button
            type="button"
            className={`goose-seg-btn${props.scope === "record" ? " is-active" : ""}`}
            aria-pressed={props.scope === "record"}
            title={props.recordLabel}
            onClick={() => props.onScope("record")}
          >
            This record
          </button>
          <button
            type="button"
            className={`goose-seg-btn${props.scope === "all" ? " is-active" : ""}`}
            aria-pressed={props.scope === "all"}
            onClick={() => props.onScope("all")}
          >
            All
          </button>
        </div>
      )}
      {searching ? (
        <input
          ref={inputRef}
          type="search"
          className="goose-sheet-search"
          placeholder="Search history…"
          aria-label="Search history"
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              toggleSearch();
            }
          }}
        />
      ) : null}
      <button
        type="button"
        className="goose-sheet-btn goose-sheet-min"
        aria-label={searching ? "Close search" : "Search history"}
        aria-expanded={searching}
        onClick={toggleSearch}
      >
        {searching ? "×" : "⌕"}
      </button>
    </div>
  );
}
