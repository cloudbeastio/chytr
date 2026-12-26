"use client";

import { useState, type ReactNode } from "react";

/**
 * Collapsible task-drawer section (T#######). Renders the same `.tb-sect`
 * chrome as a plain section, but the heading is a disclosure toggle so heavy
 * sections can start folded. Collapsing hides content only — nothing is dropped.
 */
export function TbFold({
  title,
  defaultOpen = true,
  testId,
  className,
  children,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  testId?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className={`tb-sect tb-fold${className ? ` ${className}` : ""}`}
      data-testid={testId}
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="tb-fold-sum">
        <h4>{title}</h4>
      </summary>
      {children}
    </details>
  );
}
