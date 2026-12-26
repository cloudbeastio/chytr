"use client";

import { useLayoutEffect, useRef, useState } from "react";

/**
 * Two-line narrative clamp (T#######). The full original text is always in the
 * DOM (links and line breaks preserved); CSS clamps it to `lines` rendered
 * lines. "Show more / Show less" appears only when the text actually overflows,
 * and the parent resets it on selection change by keying this component.
 */
export function ClampText({
  children,
  lines = 2,
  className = "",
}: {
  children: React.ReactNode;
  lines?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (expanded) return; // measured while clamped; keep the toggle visible
      setOverflows(el.scrollHeight - el.clientHeight > 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [expanded, children]);

  return (
    <div className={`aq-clamp ${className}`}>
      <div
        ref={ref}
        className="aq-clamp-body"
        style={
          expanded
            ? undefined
            : ({
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: lines,
                overflow: "hidden",
              } as React.CSSProperties)
        }
      >
        {children}
      </div>
      {overflows ? (
        <button
          type="button"
          className="btn-link aq-clamp-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}
