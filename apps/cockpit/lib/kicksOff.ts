/**
 * T####### items 12 + 15 — "Kicks off" lines and the waiting badge, pure helpers.
 *
 * No path-alias imports on purpose: tests import this file directly under
 * node's type stripping (same convention as approvalDeps.ts).
 */

export type KickTask = { id?: string; short_id?: string | null; title?: string | null };

export type KicksOffItem = {
  kind?: string;
  task?: KickTask | null;
  assignee?: string | null;
  waiting_on?: string[] | null;
  after?: string[] | null;
  approval?: { id?: string; title?: string | null } | null;
};

function taskLabel(t: KickTask | null | undefined): string {
  if (!t) return "";
  const sid = (t.short_id || "").trim();
  const title = (t.title || "").trim();
  return [sid, title].filter(Boolean).join(" ") || (t.id ?? "");
}

function ids(v: unknown): string {
  return Array.isArray(v) ? v.filter(Boolean).join(", ") : "";
}

/** Normalise a jsonb array / JSON string / null into items. */
export function asKicksOff(v: unknown): KicksOffItem[] {
  if (Array.isArray(v)) return v as KicksOffItem[];
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? (p as KicksOffItem[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Human lines for a card / close confirm, in the order the server returned. */
export function kicksOffLines(items: unknown): string[] {
  const out: string[] = [];
  const thens: string[] = [];
  let thenIdx = -1;
  for (const it of asKicksOff(items)) {
    if (!it || typeof it !== "object") continue;
    const label = taskLabel(it.task);
    switch (it.kind) {
      case "starts_now":
        out.push(`Starts now: ${label}${it.assignee ? ` → ${it.assignee}` : ""}`);
        break;
      case "needs_promote":
        out.push(`Needs your promote: ${label}`);
        break;
      case "still_waiting": {
        const w = ids(it.waiting_on);
        out.push(`Still waiting on ${w || "predecessors"}: ${label}`);
        break;
      }
      case "unblocks_card": {
        const t = (it.approval?.title || it.approval?.id || "").trim();
        if (t) out.push(`Unblocks card: ${t}`);
        break;
      }
      case "approved_waiting": {
        const w = ids(it.waiting_on);
        out.push(`Stays in backlog until ${w || "predecessors"}: ${label}`);
        break;
      }
      case "then": {
        const sid = (it.task?.short_id || it.task?.id || "").trim();
        if (sid) {
          if (thenIdx < 0) {
            thenIdx = out.length;
            out.push("");
          }
          thens.push(sid);
        }
        break;
      }
      default:
        break;
    }
  }
  if (thenIdx >= 0) out[thenIdx] = `Then, after it merges: ${thens.join(" → ")}`;
  return out;
}

export type WaitingBadgeTask = {
  status?: string | null;
  metadata?: Record<string, unknown> | null;
  blocked_by?: unknown;
};

type ParkRef = { short_id?: string | null };

function shortIdsFrom(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return (v as ParkRef[])
    .map((b) => (typeof b === "string" ? b : b?.short_id || ""))
    .filter((s): s is string => Boolean(s));
}

/** "Approved — waiting on T…" / "Parked — waiting on T…" or null. */
export function taskWaitingBadge(task: WaitingBadgeTask | null | undefined): string | null {
  if (!task) return null;
  const md = (task.metadata ?? {}) as Record<string, any>;
  const park = md.dependency_park as { blocked_by?: unknown } | undefined;
  const promo = md.promotion as { approved_waiting?: unknown } | undefined;
  const approvedWaiting = task.status === "backlog" && promo?.approved_waiting === true;
  const parked = !!park && typeof park === "object";
  if (!approvedWaiting && !parked) return null;
  let sids = shortIdsFrom(park?.blocked_by);
  if (!sids.length) sids = shortIdsFrom(task.blocked_by);
  const tail = sids.length ? sids.join(", ") : "predecessors";
  return `${approvedWaiting ? "Approved" : "Parked"} — waiting on ${tail}`;
}
