/**
 * resolve_meeting_desk — fixed desk lookup for meeting-ingest-note.
 *
 * T#######: a read-only preview. Follow-up cards are stamped by the DB
 * (approvals_stamp_meeting_desk_trg) from the extraction task's final route;
 * agents no longer copy `assignment` onto flags. The SQL function is the
 * SoT (public.resolve_meeting_desk). Scope is graph:write, which the CB
 * Meetings PAT already carries — no new PAT scope.
 *
 * EXECUTE on the SQL function is service_role only. The dispatcher checks
 * graph:write before run(); the RPC then uses the service client. OAuth
 * ctx.sb is the caller JWT and cannot execute the function.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type MeetingDeskToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type MeetingDeskToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: MeetingDeskToolCtx) => Promise<unknown>;
};

const RPC_TIMEOUT_MS = 20_000;
const MAX_EMAILS = 200;
const MAX_TEXT = 50_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function optUuid(v: unknown, field: string): string | null {
  const s = str(v);
  if (!s) return null;
  if (!UUID_RE.test(s)) throw new Error(`resolve_meeting_desk: ${field} is not a uuid`);
  return s;
}

function emails(v: unknown): string[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new Error("resolve_meeting_desk: attendee_emails must be an array");
  if (v.length > MAX_EMAILS) {
    throw new Error(`resolve_meeting_desk: attendee_emails exceeds ${MAX_EMAILS}`);
  }
  return v.map((item, i) => {
    if (typeof item !== "string") {
      throw new Error(`resolve_meeting_desk: attendee_emails[${i}] must be a string`);
    }
    return item.trim().slice(0, 320);
  }).filter((e) => e.length > 0);
}

function clip(v: unknown, field: string): string | null {
  const s = str(v);
  if (!s) return null;
  if (s.length > MAX_TEXT) {
    throw new Error(`resolve_meeting_desk: ${field} exceeds ${MAX_TEXT} chars`);
  }
  return s;
}

function isTransient(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /fetch|network|timeout|ECONNRESET|502|503|504/i.test(msg);
}

async function rpcResolve(sb: SupabaseClient, payload: Record<string, unknown>): Promise<unknown> {
  const call = sb.rpc("resolve_meeting_desk", { p_input: payload });
  // If the timeout wins, a later rpc rejection must not surface as unhandled.
  void call.then(() => undefined, () => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("resolve_meeting_desk: rpc timeout")), RPC_TIMEOUT_MS);
  });
  try {
    const { data, error } = await Promise.race([call, timeout]);
    if (error) throw error;
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const MEETING_DESK_TOOLS: Record<string, MeetingDeskToolDef> = {
  resolve_meeting_desk: {
    scopes: ["graph:write"],
    description:
      "Resolve the Cockpit desk for a meeting's follow-up cards (read-only preview; the DB stamps " +
      "cards itself). Returns {project_id, runtime_id, assignment, source, evidence, account_id, deal_id, links}. " +
      "Precedence (T#######): (1) public.meeting_desk_rules match on attendee email domains and title/body " +
      "(Partnerco, Clientco — fixed list, Clientco outranks Partnerco; assigned to a person, runtime_id null); " +
      "(2) the meeting's extraction task final route (set by meeting_graph_checkin with `task`); " +
      "(3) meeting_route_resolve: one active client project → it; open deal → Sales; known account → Sales; " +
      "none → CoS. The calendar desk tag is no longer read. Do NOT copy `assignment` onto " +
      "wiki_task_proposed flags — the check-in strips agent-set desks and re-stamps from the final route. " +
      "Scope graph:write.",
    inputSchema: {
      type: "object",
      properties: {
        activity_id: {
          type: "string",
          description: "meeting_note activities.id (the poll row). Used to find calendar_event_id and stored text/emails.",
        },
        calendar_event_id: {
          type: "string",
          description: "calendar_event activities.id. Used only when the note has no calendar_event_id yet.",
        },
        title: { type: "string", description: "Meeting title / summary. Unioned with the stored row." },
        body: { type: "string", description: "Note body. Unioned with the stored row. Cap 50000 chars." },
        attendee_emails: {
          type: "array",
          items: { type: "string" },
          description: "Attendee emails from the note. Unioned with calendar raw_payload.attendees and any emails in the text.",
        },
      },
    },
    async run(ctx) {
      let payload: Record<string, unknown>;
      try {
        payload = {
          activity_id: optUuid(ctx.args.activity_id, "activity_id"),
          calendar_event_id: optUuid(ctx.args.calendar_event_id, "calendar_event_id"),
          title: clip(ctx.args.title, "title"),
          body: clip(ctx.args.body, "body"),
          attendee_emails: emails(ctx.args.attendee_emails),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`resolve_meeting_desk validation: ${msg}`);
        throw err instanceof Error ? err : new Error(msg);
      }

      // graph:write was checked before run(). RPC uses the service client
      // because resolve_meeting_desk EXECUTE is service_role only.
      const sb = ctx.serviceSb;
      try {
        return await rpcResolve(sb, payload);
      } catch (err) {
        if (!isTransient(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`resolve_meeting_desk rpc failed activity=${payload.activity_id ?? ""}: ${msg}`);
          throw err instanceof Error ? err : new Error(msg);
        }
        console.error("resolve_meeting_desk transient rpc error, retrying once");
        try {
          return await rpcResolve(sb, payload);
        } catch (err2) {
          const msg = err2 instanceof Error ? err2.message : String(err2);
          console.error(`resolve_meeting_desk rpc failed after retry: ${msg}`);
          throw err2 instanceof Error ? err2 : new Error(msg);
        }
      }
    },
  },

  calendar_event_desk_tag_set: {
    scopes: ["graph:write"],
    description:
      "Set or remove the calendar desk tag on ONE calendar_event activity — the tag " +
      "resolve_meeting_desk Rule 1 reads (activities.metadata.desk_project_id). Merges into " +
      "metadata (never replaces metadata/raw_payload) and never touches activities.project_id. " +
      "Refuses non-calendar_event rows and unknown/inactive projects. Idempotent (same project " +
      "again = changed:false). Never overwrites or removes a tag this tool did not set (human " +
      "edit, role='desk' link) unless force=true. Set needs project_id + reason; remove=true " +
      "clears the tag. Scope graph:write.",
    inputSchema: {
      type: "object",
      required: ["activity_id"],
      properties: {
        activity_id: { type: "string", description: "calendar_event activities.id." },
        project_id: { type: "string", description: "Desk projects.id to tag. Required unless remove=true." },
        reason: { type: "string", description: "Why / evidence for the tag. Required when setting." },
        actor: { type: "string", description: "Who is tagging (e.g. coo-daily). Defaults to the caller identity." },
        remove: { type: "boolean", description: "Remove the tag instead of setting it." },
        force: { type: "boolean", description: "Allow overwriting/removing a tag not set by this tool. Default false." },
      },
    },
    async run(ctx) {
      const tool = "calendar_event_desk_tag_set";
      const activityId = optUuid(ctx.args.activity_id, "activity_id");
      if (!activityId) throw new Error(`${tool}: activity_id is required`);
      const projectId = optUuid(ctx.args.project_id, "project_id");
      const remove = ctx.args.remove === true;
      if (!remove && !projectId) throw new Error(`${tool}: project_id is required unless remove=true`);
      const reason = clip(ctx.args.reason, "reason");
      if (!remove && !reason) throw new Error(`${tool}: reason is required when setting a tag`);
      const actor = str(ctx.args.actor).slice(0, 200) || ctx.authUserId || ctx.patOwnerUserId || "";
      if (!actor) throw new Error(`${tool}: actor is required`);
      const payload = {
        activity_id: activityId,
        project_id: projectId,
        reason,
        actor,
        remove,
        force: ctx.args.force === true,
      };
      const { data, error } = await ctx.serviceSb.rpc("calendar_event_desk_tag_set", { p_input: payload });
      if (error) {
        console.error(`${tool} rpc failed activity=${activityId}: ${error.message}`);
        throw new Error(`${tool}: ${error.message}`);
      }
      return data;
    },
  },
};
