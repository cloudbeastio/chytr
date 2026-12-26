"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import type { ProjectDetail } from "@/lib/projects";
import {
  DESK_SECTIONS,
  deskPageHref,
  parseDeskSection,
  resolveDeskShellView,
  type DeskSection,
} from "@/lib/desk/deskViews";
import { DeskBrief } from "@/components/desk/DeskBrief";
import { DeskWorkSection, type DeskWorkPayload } from "@/components/desk/DeskWorkSection";
import {
  DeskCapabilitiesSection,
  type DeskCapabilitiesPayload,
} from "@/components/desk/DeskCapabilitiesSection";
import {
  DeskKnowledgeSection,
  type DeskKnowledgePayload,
} from "@/components/desk/DeskKnowledgeSection";
import type { TopExceptionPayload } from "@/lib/desk/topException";

type SectionPayload = Record<string, unknown> & { section?: string };

type Props = {
  deskId: string;
};

export function DeskPage({ deskId }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const section = parseDeskSection(searchParams.get("section"));

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [sectionData, setSectionData] = useState<Record<
    DeskSection,
    SectionPayload | null
  >>({
    overview: null,
    work: null,
    capabilities: null,
    knowledge: null,
  });
  const [loadedSections, setLoadedSections] = useState<Set<DeskSection>>(
    () => new Set(),
  );
  const [loadingSection, setLoadingSection] = useState<DeskSection | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const shellView = useMemo(() => {
    const capPayload = sectionData.capabilities as DeskCapabilitiesPayload | null;
    const keys = (capPayload?.capabilities ?? [])
      .map((c) => (typeof c.key === "string" ? c.key : ""))
      .filter(Boolean);
    const pType =
      project?.project && typeof project.project.project_type === "string"
        ? project.project.project_type
        : null;
    return resolveDeskShellView(pType, keys);
  }, [project, sectionData.capabilities]);

  const deskName: string =
    (typeof project?.project?.name === "string" && project.project.name) ||
    (typeof project?.project?.slug === "string" && project.project.slug) ||
    deskId;

  const loadProject = useCallback(async () => {
    try {
      const detail = await apiGet<ProjectDetail>(
        `/cockpit/api/projects/${deskId}`,
      );
      setProject(detail);
    } catch (e) {
      setProject(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [deskId]);

  const loadSection = useCallback(
    async (sec: DeskSection, cursor?: string | null, silent = false) => {
      if (!silent) setLoadingSection(sec);
      try {
        const qs = new URLSearchParams({ section: sec });
        if (cursor) qs.set("cursor", cursor);
        const payload = await apiGet<SectionPayload>(
          `/cockpit/api/projects/${deskId}/page?${qs.toString()}`,
        );
        setSectionData((prev) => {
          if (sec === "work" && cursor && prev.work) {
            const prevWork = prev.work as DeskWorkPayload;
            const next = payload as DeskWorkPayload;
            const mergedOwned = [
              ...(Array.isArray(prevWork.owned_here) ? prevWork.owned_here : []),
              ...(Array.isArray(next.owned_here) ? next.owned_here : []),
            ];
            return {
              ...prev,
              work: { ...next, owned_here: mergedOwned },
            };
          }
          return { ...prev, [sec]: payload };
        });
        setLoadedSections((s) => new Set(s).add(sec));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingSection(null);
      }
    },
    [deskId],
  );

  useEffect(() => {
    queueMicrotask(() => {
      void loadProject();
      void loadSection("overview", null, true);
      void loadSection("capabilities", null, true);
    });
  }, [loadProject, loadSection]);

  useEffect(() => {
    queueMicrotask(() => {
      if (
        section !== "overview" &&
        section !== "capabilities" &&
        !loadedSections.has(section)
      ) {
        void loadSection(section);
      }
    });
  }, [section, loadedSections, loadSection]);

  useOnDrawerRefresh(() => {
    void loadProject();
    void loadSection(section, null, true);
  });

  function setSection(sec: DeskSection) {
    const href = deskPageHref(deskId, sec);
    router.push(href);
  }

  const overviewSlice = sectionData.overview as {
    mandate?: string;
    reports_to?: { name?: string };
    next_commitment?: { title?: string; target_date?: string };
    last_verified_outcome?: { title?: string };
    top_exception?: TopExceptionPayload;
  } | null;

  const workPayload = sectionData.work as DeskWorkPayload | null;
  const workCursor =
    typeof workPayload?.next_cursor === "string"
      ? workPayload.next_cursor
      : null;

  return (
    <div className="tb-wrap desk-page-wrap">
      <DeskBrief
        deskName={deskName}
        shellView={shellView}
        overview={overviewSlice}
        workSectionHref={deskPageHref(deskId, "work")}
      />

      <nav className="desk-page-tabs" aria-label="Desk sections">
        {DESK_SECTIONS.map((sec) => (
          <button
            key={sec}
            type="button"
            className={
              sec === section ? "desk-page-tab is-active" : "desk-page-tab"
            }
            aria-current={sec === section ? "page" : undefined}
            onClick={() => setSection(sec)}
          >
            {sec.charAt(0).toUpperCase() + sec.slice(1)}
          </button>
        ))}
      </nav>

      {error ? <div className="error">{error}</div> : null}

      {section === "overview" ? (
        <section className="desk-page-section">
          <h2 className="project-work-section-title">Charter & measures</h2>
          <p className="task-desc">
            Charter state:{" "}
            {(sectionData.overview as { charter_state?: string } | null)
              ?.charter_state ?? "—"}
          </p>
          <p className="task-desc">
            Measures load from the overview read; open Goals for editors.
          </p>
          <ManageDeskLinks deskId={deskId} />
        </section>
      ) : null}

      {section === "work" ? (
        <DeskWorkSection
          deskId={deskId}
          data={workPayload}
          loading={loadingSection === "work"}
          error={null}
          onLoadMore={
            workCursor
              ? () => {
                  void loadSection("work", workCursor);
                }
              : undefined
          }
        />
      ) : null}

      {section === "capabilities" ? (
        <DeskCapabilitiesSection
          data={sectionData.capabilities as DeskCapabilitiesPayload | null}
          loading={loadingSection === "capabilities"}
          error={null}
          projectId={deskId}
        />
      ) : null}

      {section === "knowledge" ? (
        <DeskKnowledgeSection
          data={sectionData.knowledge as DeskKnowledgePayload | null}
          loading={loadingSection === "knowledge"}
          error={null}
        />
      ) : null}

      <p className="task-desc drawer-footnote">
        <Link href={`/desks?open=projects:${deskId}`}>Quick view in drawer</Link>
        {" · "}
        <span className="mono">{pathname}?section={section}</span>
      </p>
    </div>
  );
}

function ManageDeskLinks({ deskId }: { deskId: string }) {
  return (
    <div className="desk-manage-links">
      <h3 className="project-work-section-title">Manage desk</h3>
      <ul className="drawer-activity">
        <li>
          <Link href={`/goals?desk=${encodeURIComponent(deskId)}&tab=charters`}>
            Charter editor
          </Link>
        </li>
        <li>
          <Link href="/desks?view=team">Reporting line (org chart)</Link>
        </li>
        <li>
          <Link href="/settings/routines">Schedules & routines</Link>
        </li>
        <li>
          <Link href={`/desks?open=projects:${deskId}`}>
            Capability & binding tools (drawer)
          </Link>
        </li>
      </ul>
    </div>
  );
}