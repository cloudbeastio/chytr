"use client";

import { useEffect, useId, useRef, useState, type MouseEvent } from "react";

export type RowActionItem = {
  label: string;
  onClick: () => void;
  danger?: boolean;
};

type Props = {
  primaryLabel: string;
  onPrimary: () => void;
  more?: RowActionItem[];
};

/** `{primary} | …` — primary is the main verb; overflow holds the rest. */
export function RowActions({ primaryLabel, onPrimary, more = [] }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent | globalThis.MouseEvent) {
      const el = rootRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function stop(e: MouseEvent) {
    e.stopPropagation();
  }

  return (
    <div ref={rootRef} className="row-actions" onClick={stop}>
      <button
        type="button"
        className="btn btn-primary row-actions-main"
        onClick={onPrimary}
      >
        {primaryLabel}
      </button>
      {more.length > 0 ? (
        <>
          <button
            type="button"
            className="btn row-actions-more"
            aria-label="More actions"
            aria-expanded={open}
            aria-controls={menuId}
            onClick={() => setOpen((v) => !v)}
          >
            …
          </button>
          {open ? (
            <div id={menuId} className="row-actions-menu" role="menu">
              {more.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  className={
                    item.danger
                      ? "row-actions-item row-actions-item-danger"
                      : "row-actions-item"
                  }
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
