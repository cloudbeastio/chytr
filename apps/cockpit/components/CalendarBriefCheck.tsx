"use client";

import { useState, useCallback } from "react";
import { apiGet } from "@/lib/api/client";

/** Test of a calendar workflow: the upcoming meetings, and which would get a brief (T#######). */
type EventItem = {
  activity_id: string;
  title: string | null;
  starts_at: string;
  all_day: boolean;
  would_get_brief: boolean;
  reason: string | null;
};

type CalendarPreview = {
  ok: true;
  days: number;
  would_get_brief: number;
  events: EventItem[];
};

export function CalendarBriefCheck({ templateId }: { templateId: string }) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CalendarPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<CalendarPreview>(
        `/cockpit/api/workflows/${templateId}/calendar-preview`,
      );
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }, [templateId]);

  return (
    <div>
      <button className="btn" type="button" onClick={check} disabled={loading}>
        {loading ? "Checking…" : "Check my meetings"}
      </button>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {result && !error && (
        <>
          {result.events.length === 0 ? (
            <p className="hint" role="status">
              No meetings in chytr for the next {result.days} days. Nothing was created.
            </p>
          ) : (
            <>
              <p className="hint" role="status">
                {result.would_get_brief} of {result.events.length} upcoming meetings would get a brief now. Nothing was created.
              </p>
              <ul className="wf-brief-check">
                {result.events.map((ev) => (
                  <li key={ev.activity_id}>
                    <span>{ev.title ?? "(untitled)"}</span>{" "}
                    <span>
                      {ev.all_day
                        ? new Date(ev.starts_at).toLocaleDateString(undefined, { timeZone: "UTC" })
                        : new Date(ev.starts_at).toLocaleString()}
                    </span>{" "}
                    {ev.would_get_brief ? (
                      <strong>gets a brief</strong>
                    ) : (
                      <span className="hint">{ev.reason ?? "Left out."}</span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
