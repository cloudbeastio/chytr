"use client";

import type { ReactNode } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { isUuid } from "@/lib/agentDetail";

/**
 * An agent name that opens the agent detail view (T#######) in the entity
 * drawer — used on task assignee/QA/reviewer rows and work-item runtime rows.
 * Falls back to plain text when there is no drawer or the id is not a runtime
 * uuid (older `claimed_by` values are free-text agent ids).
 */
export function AgentLink({
  runtimeId,
  children,
  className,
}: {
  runtimeId: string | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const drawer = useEntityDrawerOptional();
  if (!drawer || !isUuid(runtimeId)) return <>{children}</>;
  return (
    <button
      type="button"
      className={className ? `linkish ${className}` : "linkish"}
      data-testid="agent-link"
      title="Open agent"
      onClick={(e) => {
        e.stopPropagation();
        drawer.openEntity("agent_runtimes", runtimeId);
      }}
    >
      {children}
    </button>
  );
}
