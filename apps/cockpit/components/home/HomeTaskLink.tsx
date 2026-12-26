"use client";
// T####### design §7.10
// Home rows open in place
// with an href fallback.

import type { ReactNode, MouseEvent } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { useGooseOptional } from "@/components/goose/GooseProvider";

function plainClick(e: MouseEvent<HTMLAnchorElement>): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented;
}

export function HomeTaskLink({
  taskId,
  className,
  title,
  children,
  href: hrefProp,
}: {
  taskId: string;
  className?: string;
  title?: string;
  children: ReactNode;
  /** Fallback navigation href (e.g. taskPinHref). Defaults to same-page ?open=tasks: */
  href?: string;
}) {
  const drawer = useEntityDrawerOptional();
  const href = hrefProp ?? `?open=tasks:${encodeURIComponent(taskId)}`;
  return (
    <a
      href={href}
      className={className}
      title={title}
      onClick={(e) => {
        if (plainClick(e) && drawer) {
          e.preventDefault();
          drawer.openEntity("tasks", taskId);
        }
      }}
    >
      {children}
    </a>
  );
}

export function HomeRecordLink({ table, id, className, title, children }: { table: string; id: string; className?: string; title?: string; children: ReactNode }) {
  const drawer = useEntityDrawerOptional();
  const href = `?open=${encodeURIComponent(table)}:${encodeURIComponent(id)}`;
  return (
    <a
      href={href}
      className={className}
      title={title}
      onClick={(e) => {
        if (plainClick(e) && drawer) {
          e.preventDefault();
          drawer.openEntity(table, id);
        }
      }}
    >
      {children}
    </a>
  );
}

export function HomeThreadLink({ threadId, href, className, title, children }: { threadId: string; href: string; className?: string; title?: string; children: ReactNode }) {
  const goose = useGooseOptional();
  return (
    <a
      href={href}
      className={className}
      title={title}
      onClick={(e) => {
        if (plainClick(e) && goose && goose.enabled) {
          e.preventDefault();
          goose.openThread(threadId);
          goose.setMode("page", { kind: "route", route: "/home" }, "open");
        }
      }}
    >
      {children}
    </a>
  );
}
