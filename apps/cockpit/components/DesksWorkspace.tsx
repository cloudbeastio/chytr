"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { OrgStructureBoard } from "@/components/OrgStructureBoard";
import { ProjectsBoard } from "@/components/ProjectsBoard";
import { PortfolioBoard } from "@/components/portfolio/PortfolioBoard";
import { useTaskFirst } from "@/components/TaskFirstProvider";

/**
 * Desks surface with Team (org chart) + List (projects table) views — same
 * pattern as ApprovalsWorkspace (the operator, 2026-10-02, T#######). View lives in
 * `?view=` and is remembered in localStorage. Portfolio view when task-first
 * is on (T####### B1).
 */

export type DesksView = "team" | "list" | "portfolio";

const VIEW_STORAGE_KEY = "cockpit.desks.view";
const BASE_VIEWS = new Set<DesksView>(["team", "list"]);

function validViews(taskFirst: boolean): Set<DesksView> {
  if (taskFirst) return new Set<DesksView>(["team", "list", "portfolio"]);
  return BASE_VIEWS;
}

function parseView(
  raw: string | null | undefined,
  taskFirst: boolean,
): DesksView | null {
  if (!raw) return null;
  const v = raw as DesksView;
  return validViews(taskFirst).has(v) ? v : null;
}

function readStoredView(taskFirst: boolean): DesksView | null {
  try {
    return parseView(localStorage.getItem(VIEW_STORAGE_KEY), taskFirst);
  } catch {
    return null;
  }
}

function writeStoredView(view: DesksView) {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    /* ignore quota / private mode */
  }
}

export function DesksWorkspace({
  userId,
  initialView = "team",
}: {
  userId: string;
  initialView?: DesksView;
}) {
  const taskFirst = useTaskFirst();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [view, setView] = useState<DesksView>(
    parseView(searchParams.get("view"), taskFirst) ?? initialView,
  );

  // Hydrate: URL wins, else last stored preference.
  useEffect(() => {
    const fromUrl = parseView(searchParams.get("view"), taskFirst);
    if (fromUrl) {
      writeStoredView(fromUrl);
      return;
    }
    const stored = readStoredView(taskFirst);
    if (stored && stored !== view) {
      setView(stored);
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", stored);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    }
    // One-shot hydrate on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back/forward on ?view=.
  useEffect(() => {
    const fromUrl = parseView(searchParams.get("view"), taskFirst);
    if (fromUrl && fromUrl !== view) setView(fromUrl);
    if (!fromUrl && view === "portfolio" && !taskFirst) {
      setView("list");
    }
  }, [searchParams, view, taskFirst]);

  const selectView = useCallback(
    (next: DesksView) => {
      if (next === view) return;
      setView(next);
      writeStoredView(next);
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [view, pathname, router, searchParams],
  );

  const viewOptions: DesksView[] = taskFirst
    ? ["portfolio", "list", "team"]
    : ["team", "list"];

  const toggle = (
    <div className="view-toggle" role="tablist" aria-label="Desks view">
      {viewOptions.map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          className={view === v ? "active" : undefined}
          onClick={() => selectView(v)}
        >
          {v === "team" ? "Team" : v === "list" ? "List" : "Portfolio"}
        </button>
      ))}
    </div>
  );

  if (view === "team") {
    return <OrgStructureBoard userId={userId} viewToggle={toggle} />;
  }
  if (view === "portfolio" && taskFirst) {
    return <PortfolioBoard userId={userId} viewToggle={toggle} />;
  }
  return <ProjectsBoard userId={userId} viewToggle={toggle} title="Desks" />;
}