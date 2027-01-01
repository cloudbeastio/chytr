"use client";

import { useMemo, useState } from "react";
import type { QuickCreateMode } from "@/components/QuickCreate";
import { MeetingLifecycleSections } from "@/components/MeetingLifecycle";
import { BriefText } from "@/components/timeline/BriefText";
import { apiSend } from "@/lib/api/client";
import { EMPTY_LIFECYCLE } from "@/lib/timelineLifecycle";
import {
  fusedEventKey,
  legacyEventKey,
  timelineTitle,
  timelineWikiPath,
  wikiUrl,
  type FusedItem,
  type TimelineItem,
  type TimelineRelated,
} from "@/lib/cbmainOps";
import { normDomain } from "@/lib/domain";
import {
  canOfferTimelineLink,
  suggestTimelineLinks,
  type TimelineLinkCandidate,
} from "@/lib/timelineLink";

/**
 * Timeline/Calendar event cards — lifted out of the old TimelinePanel so both
 * the Calendar's List view (inline) and its Month/Day/Multi-day event drawer
 * (`components/timeline/CalendarEventDrawer.tsx`) render the exact same card,
 * per the Calendar rebuild task ("do not invent a new card").
 */

/**
 * `legacyEventKey`/`fusedEventKey` now live in `lib/cbmainOps.ts` (T#######) so the
 * lean `getCalendarGrid` projection can key its rows the same way without importing
 * this "use client" module. Re-exported here so existing importers (`CalendarPanel`,
 * `CalendarEventDrawer`) don't need to change their import path.
 */
export { fusedEventKey, legacyEventKey };

export function MeetingCard({
  item,
  onCreate,
  onChanged,
}: {
  item: TimelineItem;
  onCreate: (mode: Exclude<QuickCreateMode, null>, item: TimelineItem) => void;
  onChanged: () => void;
}) {
  const title = timelineTitle(item);
  const path = timelineWikiPath(item);
  const href = wikiUrl(path);
  const when = item.occurred_at
    ? new Date(item.occurred_at).toLocaleString()
    : "—";
  const kind =
    item.type === "meeting_note"
      ? "meeting"
      : item.type === "wiki_meeting_brief"
        ? "brief"
        : (item.type || "item").replace(/_/g, " ");
  const domain = normDomain(item.domain);

  return (
    <article className="card meeting-card" data-domain={domain ?? "personal"}>
      <h3>{title}</h3>
      <div className="meta">
        {when} · <span className="chip chip-shared">{kind}</span>
        {href ? (
          <>
            {" "}
            ·{" "}
            <a href={href} target="_blank" rel="noreferrer">
              wiki
            </a>
          </>
        ) : null}
      </div>
      <MeetingLifecycleSections
        life={item.lifecycle || EMPTY_LIFECYCLE}
        work={item.work}
        onAddTask={() => onCreate("task", item)}
        onAddComment={() => onCreate("comment", item)}
        onChanged={onChanged}
      />
    </article>
  );
}

/**
 * merged=positive, call-only=neutral/active, brief-only=warn (D9 §8.3-8.5).
 * gap=warn — arm C's "we captured nothing" card (completeness redesign §2);
 * `chip-gap` styling itself is owned by the globals.css/domain.ts drone, this
 * only names the class per the contract. held-stub reuses `chip-warn` (a
 * lighter warn treatment than `chip-gap`) so it reads distinctly from a live
 * Gap card while still flagging open capture debt — see §6.1 "Held — stub
 * must not collapse into Held."
 */
export function fusionChipClass(status: FusedItem["fusion_status"]): string {
  if (status === "merged") return "chip-ok";
  if (status === "brief-only") return "chip-warn";
  if (status === "gap") return "chip-gap";
  if (status === "held-stub") return "chip-warn";
  return "chip-off";
}

/** Gap label branches on `gap_reason` — past "no-record" vs future "needs-brief". */
export function fusionLabel(item: FusedItem): string {
  if (item.fusion_status === "merged") return "merged";
  if (item.fusion_status === "brief-only") return "brief only";
  if (item.fusion_status === "held-stub") return "Held — stub";
  if (item.fusion_status === "gap") {
    return item.gap_reason === "needs-brief"
      ? "⚠ Gap — unbriefed"
      : "⚠ Gap — no record";
  }
  return "call only";
}

type GapActionKind = "log-call" | "generate-brief" | "not-held" | "exclude";

const GAP_ACTIONS_PAST: { action: GapActionKind; label: string }[] = [
  { action: "log-call", label: "Log this call" },
  { action: "not-held", label: "Mark not-held" },
  { action: "exclude", label: "Exclude" },
];
const GAP_ACTIONS_FUTURE: { action: GapActionKind; label: string }[] = [
  { action: "generate-brief", label: "Generate brief" },
  { action: "exclude", label: "Exclude" },
];

/**
 * Gap action row (completeness redesign §6, Phase 3b) — click-to-propose,
 * never auto-propose. Each button POSTs `/api/gap-action`, which inserts a
 * PENDING `approvals` row for the operator to review — it never writes to the wiki
 * repo and never applies the underlying action itself (draft-and-hold, same
 * discipline as every other agent output in this repo). Only the actions
 * relevant to `gap_reason` are shown (past no-record vs. future needs-brief
 * — design doc §6). Each button flips to a disabled "proposed ✓" state on
 * success so the operator can see what's already queued without re-fetching.
 */
export function GapActionRow({ item }: { item: FusedItem }) {
  const [busy, setBusy] = useState<GapActionKind | null>(null);
  const [proposed, setProposed] = useState<Set<GapActionKind>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const eventId = item.gap_event_id || null;
  const actions =
    item.gap_reason === "needs-brief" ? GAP_ACTIONS_FUTURE : GAP_ACTIONS_PAST;

  async function propose(action: GapActionKind) {
    if (!eventId) {
      setError("No calendar event id on this card yet — can't propose.");
      return;
    }
    setBusy(action);
    setError(null);
    try {
      await apiSend("/api/gap-action", "POST", {
        action,
        event_id: eventId,
        title: item.title,
        occurred_at: item.occurred_at,
        domain: item.domain,
        gap_reason: item.gap_reason,
      });
      setProposed((prev) => new Set(prev).add(action));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="actions gap-actions">
      {actions.map(({ action, label }) => {
        const isProposed = proposed.has(action);
        return (
          <button
            key={action}
            type="button"
            className="chip chip-gap-action"
            disabled={busy != null || isProposed || !eventId}
            title={
              !eventId
                ? "Waiting on the calendar event id (arm-C migration)"
                : isProposed
                  ? "Proposed — awaiting your review in /approvals"
                  : undefined
            }
            onClick={() => void propose(action)}
          >
            {isProposed ? "proposed ✓" : busy === action ? "…" : label}
          </button>
        );
      })}
      {error ? <span className="error gap-action-error">{error}</span> : null}
    </div>
  );
}

/**
 * C3 human confirm — Gap ↔ extracted notes. Suggests same-day / title /
 * attendee twins from the fused strip; one click stamps event_id.
 */
export function LinkRecordRow({
  item,
  peers,
  onLinked,
}: {
  item: FusedItem;
  peers: FusedItem[];
  onLinked: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const candidates = useMemo(
    () => suggestTimelineLinks(item, peers),
    [item, peers],
  );

  if (!canOfferTimelineLink(item)) return null;

  const isGap = item.fusion_status === "gap";
  const label = isGap ? "Link notes" : "Link invite";

  async function apply(c: TimelineLinkCandidate) {
    const eventId = item.gap_event_id || c.event_id;
    const meetingId = item.meeting?.activity_id || c.meeting_activity_id;
    if (!eventId || !meetingId) {
      setError("Missing event or meeting id.");
      return;
    }
    const key = `${meetingId}:${eventId}`;
    setBusy(key);
    setError(null);
    try {
      await apiSend("/cockpit/api/timeline/link", "POST", {
        event_id: eventId,
        meeting_activity_id: meetingId,
      });
      onLinked();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="timeline-link">
      <button
        type="button"
        className="chip chip-gap-action"
        onClick={() => setOpen((v) => !v)}
      >
        {open
          ? "Hide matches"
          : candidates.length
            ? `${label} (${candidates.length})`
            : label}
      </button>
      {open ? (
        candidates.length === 0 ? (
          <p className="timeline-work-empty">
            No same-day / title match in this window.
          </p>
        ) : (
          <ul className="timeline-link-list">
            {candidates.map((c) => {
              const key = `${c.meeting_activity_id || ""}:${c.event_id || ""}:${c.title}`;
              const when = c.occurred_at
                ? new Date(c.occurred_at).toLocaleString()
                : "—";
              return (
                <li key={key} className="timeline-link-item">
                  <div>
                    <strong>{c.title}</strong>
                    <div className="meta">
                      {when}
                      {c.reasons.length
                        ? ` · ${c.reasons.join(", ")}`
                        : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="chip chip-gap-action"
                    disabled={busy != null}
                    onClick={() => void apply(c)}
                  >
                    {busy ===
                    `${c.meeting_activity_id || item.meeting?.activity_id || ""}:${item.gap_event_id || c.event_id || ""}`
                      ? "…"
                      : "Link"}
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : null}
      {error ? <span className="error gap-action-error">{error}</span> : null}
    </div>
  );
}

/**
 * Resolve a fused row's enriched anchor from the same `briefs`/`meetings`
 * arrays the old MeetingCard view reads (both carry `related`,
 * `executive_summary`, `work` via `attachTimelineWork`). Prefer the meeting
 * activity (the held record) over the brief; if both are enriched, merge
 * their `related` chips (deduped by type+id) and anchor on the meeting's
 * summary/work — the meeting is the richer, post-call record.
 */
export function resolveFusedAnchor(
  item: FusedItem,
  byId: Map<string, TimelineItem>,
): TimelineItem | undefined {
  const meetingId = item.meeting?.activity_id
    ? String(item.meeting.activity_id)
    : null;
  const briefId = item.brief?.activity_id
    ? String(item.brief.activity_id)
    : null;
  const meetingAnchor = meetingId ? byId.get(meetingId) : undefined;
  const briefAnchor = briefId ? byId.get(briefId) : undefined;

  if (meetingAnchor && briefAnchor) {
    const seen = new Set<string>();
    const merged: TimelineRelated[] = [];
    for (const r of [
      ...(meetingAnchor.related || []),
      ...(briefAnchor.related || []),
    ]) {
      const key = `${r.type || ""}:${r.id || r.label || r.name || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(r);
    }
    return { ...meetingAnchor, related: merged };
  }
  return meetingAnchor || briefAnchor;
}

export function FusedCard({
  item,
  peers,
  anchor,
  onCreate,
  onChanged,
}: {
  item: FusedItem;
  peers: FusedItem[];
  anchor?: TimelineItem;
  onCreate: (mode: Exclude<QuickCreateMode, null>, item: TimelineItem) => void;
  onChanged: () => void;
}) {
  const when = item.occurred_at
    ? new Date(item.occurred_at).toLocaleString()
    : "—";
  const domain = normDomain(item.domain);
  const isGap = item.fusion_status === "gap";
  const isHeldStub = item.fusion_status === "held-stub";
  const briefHref = wikiUrl(item.brief?.wiki_path);
  const meetingHref = wikiUrl(item.meeting?.wiki_path);
  return (
    <article className="card meeting-card" data-domain={domain ?? "personal"}>
      <h3>{item.title || "Untitled"}</h3>
      <div className="meta">
        {when}
        {domain ? (
          <>
            {" "}
            · <span className={`chip chip-${domain}`}>{domain}</span>
          </>
        ) : null}{" "}
        ·{" "}
        <span
          className={`chip ${fusionChipClass(item.fusion_status)}`}
          data-gap-reason={isGap ? item.gap_reason : undefined}
        >
          {fusionLabel(item)}
        </span>
        {isHeldStub ? (
          <>
            {" "}
            · <span className="chip chip-off">awaiting notes</span>
          </>
        ) : null}
      </div>
      {item.chips?.length ? (
        <div className="chips">
          {item.chips.map((c, i) => (
            <span key={`${c}-${i}`} className="chip chip-off">
              {c}
            </span>
          ))}
        </div>
      ) : null}
      {item.brief?.activity_id ? <BriefText activityId={item.brief.activity_id} /> : null}
      <MeetingLifecycleSections
        life={
          item.lifecycle ||
          anchor?.lifecycle ||
          EMPTY_LIFECYCLE
        }
        work={anchor?.work}
        onAddTask={() =>
          onCreate("task", anchor || ({
            id: item.meeting?.activity_id || item.brief?.activity_id || item.title,
            type: item.meeting ? "meeting_note" : "wiki_meeting_brief",
            summary: item.title,
          } as TimelineItem))
        }
        onAddComment={() =>
          onCreate("comment", anchor || ({
            id: item.meeting?.activity_id || item.brief?.activity_id || item.title,
            type: item.meeting ? "meeting_note" : "wiki_meeting_brief",
            summary: item.title,
          } as TimelineItem))
        }
        onChanged={onChanged}
      />
      <div className="actions">
        {briefHref ? (
          <a href={briefHref} target="_blank" rel="noreferrer">
            brief
          </a>
        ) : null}
        {meetingHref ? (
          <a href={meetingHref} target="_blank" rel="noreferrer">
            meeting
          </a>
        ) : null}
        {!briefHref && !meetingHref && !isGap && !item.brief ? (
          <p className="timeline-work-empty">No wiki link yet.</p>
        ) : null}
      </div>
      {isGap ? <GapActionRow item={item} /> : null}
      <LinkRecordRow item={item} peers={peers} onLinked={onChanged} />
    </article>
  );
}
