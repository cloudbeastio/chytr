/**
 * T####### — who did this? Every comment and task-update entry in Cockpit shows the
 * authoring agent runtime's name next to its timestamp (the operator, 2026-11-11 7:19p PT):
 *   "Reviewer (CPO) · Nov 11, 7:19 PM PT"
 * When no runtime was declared the row is attributed to the user, with an explicit marker:
 *   "the operator (no runtime) · Nov 11, 7:19 PM PT"
 *
 * Pure (no React, no `@/` imports) so tests import it directly under node.
 */

export const JOE_USER_ID_FOR_LABELS = "00000000-0000-0000-0000-000000000001";

/** How the install owner reads in a list. The chytr export ships "Owner" (scripts/oss/manifest.json, textRules). */
export const OWNER_LABEL = "Owner";

export type RuntimeNameSource =
  | ReadonlyMap<string, string>
  | ReadonlyArray<{ id: string; name: string }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function runtimeName(id: string, runtimes: RuntimeNameSource | null | undefined): string | null {
  if (!runtimes) return null;
  if ("get" in runtimes && typeof (runtimes as ReadonlyMap<string, string>).get === "function") {
    return (runtimes as ReadonlyMap<string, string>).get(id) ?? null;
  }
  const hit = (runtimes as ReadonlyArray<{ id: string; name: string }>).find((r) => r.id === id);
  return hit?.name ?? null;
}

/** "Nov 11, 7:19 PM PT" — always Pacific, whatever the viewer's browser zone. */
export function formatPtTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const s = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
  return `${s.replace(/ /g, " ")} PT`;
}

/** Label for the user a row falls back to when no runtime was declared. */
export function userLabel(userId: string | null | undefined): string {
  if (!userId) return "Unknown user";
  if (userId === JOE_USER_ID_FOR_LABELS) return OWNER_LABEL;
  if (UUID_RE.test(userId)) return `User ${userId.slice(0, 8)}`;
  return userId; // a free-text actor (e.g. "actor:meeting-ingest-note") reads as itself
}

/**
 * The actor half of the stamp. A declared runtime wins; an unknown runtime id still shows
 * (truncated) rather than silently collapsing to the user.
 */
export function actorLabel(opts: {
  runtimeId?: string | null;
  userId?: string | null;
  runtimes?: RuntimeNameSource | null;
}): string {
  const rid = opts.runtimeId?.trim();
  if (rid) return runtimeName(rid, opts.runtimes) ?? `Runtime ${rid.slice(0, 8)}`;
  return `${userLabel(opts.userId)} (no runtime)`;
}

/** Full stamp: "<actor> · <Mon D, h:mm AM PT>". */
export function actorStamp(opts: {
  runtimeId?: string | null;
  userId?: string | null;
  at?: string | null;
  runtimes?: RuntimeNameSource | null;
}): string {
  return `${actorLabel(opts)} · ${formatPtTimestamp(opts.at)}`;
}

export type FieldUpdate = {
  at?: string;
  actor?: string;
  actor_runtime_id?: string | null;
  via?: string;
  fields?: Record<string, { before?: unknown; after?: unknown }>;
  links?: Record<string, unknown>;
  parent?: unknown;
};

/** tasks.metadata.field_updates, newest first; tolerant of junk. */
export function fieldUpdatesOf(metadata: Record<string, unknown> | null | undefined): FieldUpdate[] {
  const raw = metadata?.field_updates;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is FieldUpdate => !!e && typeof e === "object" && !Array.isArray(e))
    .slice()
    .reverse();
}

/**
 * For an entry with no actor_runtime_id: older rows stored the runtime uuid (or the user
 * uuid) in `actor`. Use it as the runtime only when it IS a known runtime; otherwise it is
 * the user.
 */
export function entryActor(
  e: FieldUpdate,
  runtimes?: RuntimeNameSource | null,
): { runtimeId: string | null; userId: string | null } {
  if (e.actor_runtime_id) return { runtimeId: e.actor_runtime_id, userId: null };
  const a = typeof e.actor === "string" ? e.actor.trim() : "";
  if (a && runtimeName(a, runtimes)) return { runtimeId: a, userId: null };
  return { runtimeId: null, userId: a || null };
}

/** One-line summary of what an entry changed: "status: doing → review" / "title, due_date". */
export function describeFieldUpdate(e: FieldUpdate): string {
  const fields = e.fields ?? {};
  const keys = Object.keys(fields);
  if (keys.length === 1 && keys[0] === "status") {
    const s = fields.status ?? {};
    return `status: ${String(s.before ?? "—")} → ${String(s.after ?? "—")}`;
  }
  const parts = [...keys];
  if (e.links && Object.keys(e.links).length) parts.push("links");
  if (e.parent !== undefined) parts.push("parent");
  return parts.length ? `updated ${parts.join(", ")}` : "updated";
}
