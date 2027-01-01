"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { renderSimpleMarkdown } from "@/lib/simpleMarkdown";

/** The text of the pre-call brief on a calendar event (T#######). `activityId` is the brief's own activity. */
export function BriefText({ activityId }: { activityId: string }) {
  const [got, setGot] = useState<{ id: string; body?: string | null; error?: string } | null>(null);

  useEffect(() => {
    let gone = false;
    apiGet<{ activity: { brief_body?: string | null } }>(`/cockpit/api/activities/${activityId}`)
      .then((r) => { if (!gone) setGot({ id: activityId, body: r.activity.brief_body }); })
      .catch((e) => { if (!gone) setGot({ id: activityId, error: e instanceof Error ? e.message : String(e) }); });
    return () => { gone = true; };
  }, [activityId]);

  // An answer for the event that was open before does not count.
  const { body, error } = got?.id === activityId ? got : { body: null, error: undefined };
  if (error) return <div className="error" role="alert">The brief could not be loaded: {error}</div>;
  if (!body) return null;
  return (
    <section className="brief-text" aria-label="Brief">
      <h4>Brief</h4>
      {renderSimpleMarkdown(body)}
    </section>
  );
}
