"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  QuickCreateModals,
  type QuickCreateMode,
  type QuickCreateRelated,
} from "@/components/QuickCreate";
import {
  FusedCard,
  MeetingCard,
  fusedEventKey,
  legacyEventKey,
  resolveFusedAnchor,
} from "@/components/timeline/EventCard";
import { apiGet } from "@/lib/api/client";
import {
  timelineTitle,
  type FusedItem,
  type TimelineItem,
} from "@/lib/cbmainOps";
import { normDomain, type Domain } from "@/lib/domain";
import { activityIdFromEventKey } from "@/lib/eventKey";

type CreateTarget = {
  mode: Exclude<QuickCreateMode, null>;
  related: QuickCreateRelated;
  domain: Domain;
};


/**
 * Calendar event drawer body — the same `FusedCard`/`MeetingCard` content the
 * Calendar's List view renders inline, re-hosted in the entity drawer for a
 * Month/Day/Multi-day event click (Calendar rebuild task: "do not invent a
 * new card — reuse current Timeline event card content in the drawer").
 * `id` is a `fusedEventKey`/`legacyEventKey` string (see EventCard.tsx),
 * opened via `drawer.openEntity("calendar_events", id)`.
 */
export function CalendarEventBody({
  id,
  userId,
}: {
  id: string;
  userId?: string;
}) {
  const [briefs, setBriefs] = useState<TimelineItem[]>([]);
  const [meetings, setMeetings] = useState<TimelineItem[]>([]);
  const [fused, setFused] = useState<FusedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState<CreateTarget | null>(null);
  /** G10 fallback: the one activity, fetched by id when it is outside the window. */
  const [single, setSingle] = useState<TimelineItem | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        briefs: TimelineItem[];
        meetings: TimelineItem[];
        fused?: FusedItem[] | null;
      }>("/cockpit/api/timeline");
      const briefRows = res.briefs || [];
      const meetingRows = res.meetings || [];
      const fusedRows = res.fused || [];
      setBriefs(briefRows);
      setMeetings(meetingRows);
      setFused(fusedRows);

      // T####### / G10 — the timeline is a bounded window, so a deep link to an
      // older event (what an `activity → calendar event` link produces) used to
      // render "Event not found" even though the row exists. Fetch that one
      // activity by id instead of widening the window for every drawer open.
      const inWindow =
        fusedRows.some((f) => fusedEventKey(f) === id) ||
        [...briefRows, ...meetingRows].some((it) => legacyEventKey(it) === id);
      if (inWindow) {
        setSingle(null);
      } else {
        const activityId = activityIdFromEventKey(id);
        if (!activityId) {
          setSingle(null);
        } else {
          try {
            const one = await apiGet<{ activity: TimelineItem }>(
              `/cockpit/api/activities/${activityId}`,
            );
            setSingle(one?.activity ?? null);
          } catch {
            // Genuinely gone (or not readable) — the not-found message stands.
            setSingle(null);
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load, id]);

  const timelineById = useMemo(() => {
    const m = new Map<string, TimelineItem>();
    for (const it of [...briefs, ...meetings]) m.set(String(it.id), it);
    return m;
  }, [briefs, meetings]);

  function openCreate(mode: Exclude<QuickCreateMode, null>, item: TimelineItem) {
    setCreate({
      mode,
      related: {
        type: item.type || "wiki_meeting_brief",
        id: item.id,
        label: timelineTitle(item),
      },
      domain: normDomain(item.domain) || "shared",
    });
  }

  if (loading) return <p className="task-desc">Fetching event…</p>;
  if (error) return <div className="error">{error}</div>;

  // G10 — outside the timeline window, but the activity itself was readable.
  if (single) {
    return (
      <>
        <MeetingCard item={single} onCreate={openCreate} onChanged={() => void load()} />
        <QuickCreateModals
          userId={userId || ""}
          mode={create?.mode ?? null}
          related={create?.related}
          defaultDomain={create?.domain || "shared"}
          onClose={() => {
            setCreate(null);
            void load();
          }}
        />
      </>
    );
  }

  if (id.startsWith("f:")) {
    const item = fused.find((f) => fusedEventKey(f) === id);
    if (!item) return <div className="empty">Event not found — it may have moved.</div>;
    const anchor = resolveFusedAnchor(item, timelineById);
    return (
      <>
        <FusedCard
          item={item}
          peers={fused}
          anchor={anchor}
          onCreate={openCreate}
          onChanged={() => void load()}
        />
        <QuickCreateModals
          userId={userId || ""}
          mode={create?.mode ?? null}
          related={create?.related}
          defaultDomain={create?.domain || "shared"}
          onClose={() => {
            setCreate(null);
            void load();
          }}
        />
      </>
    );
  }

  const item = [...briefs, ...meetings].find((it) => legacyEventKey(it) === id);
  if (!item) return <div className="empty">Event not found — it may have moved.</div>;
  return (
    <>
      <MeetingCard item={item} onCreate={openCreate} onChanged={() => void load()} />
      <QuickCreateModals
        userId={userId || ""}
        mode={create?.mode ?? null}
        related={create?.related}
        defaultDomain={create?.domain || "shared"}
        onClose={() => {
          setCreate(null);
          void load();
        }}
      />
    </>
  );
}
