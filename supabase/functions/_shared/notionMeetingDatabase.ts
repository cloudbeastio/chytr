// Which Notion database the meeting sync reads, and whether it can (T#######).
// Every way the setup can be incomplete is one MeetingSyncConfigError with a sentence a person can act on.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecret } from "./integrationSecret.ts";
import { type NotionProp, retrieveDatabase } from "./notionApi.ts";
import { MEETING_NOTES_DB_ID_DEFAULT } from "./notionMeetingReadiness.ts";

export class MeetingSyncConfigError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MeetingSyncConfigError";
    this.code = code;
  }
}

export function parseNotionDatabaseId(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let s = raw.trim();
  if (s === "") return null;
  const qIdx = s.indexOf("?");
  const hIdx = s.indexOf("#");
  let cut = s.length;
  if (qIdx !== -1) cut = Math.min(cut, qIdx);
  if (hIdx !== -1) cut = Math.min(cut, hIdx);
  s = s.slice(0, cut);
  const segments = s.split("/").filter((seg) => seg !== "");
  if (segments.length === 0) return null;
  const segment = segments[segments.length - 1];
  const dashedRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (dashedRe.test(segment)) {
    return segment.toLowerCase();
  }
  const m = segment.match(/([0-9a-f]{32})$/i);
  if (!m) return null;
  const hex = m[1].toLowerCase();
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20, 32);
}

export type DatabaseProps = Record<string, { type?: string }>;

/** Notion calls a text column rich_text in its API and "Text" in its app. */
const columnType = (t: string | undefined) => t === "rich_text" ? "text" : t;

export function meetingDatabaseProblem(props: DatabaseProps): string | null {
  if (!props.Summary) {
    return 'The Notion database has no "Summary" column. Add a text column named exactly Summary; a note is saved once its Summary is filled in.';
  }
  if (props.Summary.type !== "rich_text") {
    return `The "Summary" column in the Notion database is a ${columnType(props.Summary.type)} column. It has to be a text column.`;
  }
  if (props.Date && props.Date.type !== "date") {
    return `The "Date" column in the Notion database is a ${columnType(props.Date.type)} column. It has to be a date column.`;
  }
  return null;
}

export function notionAccessError(status: number, notionMessage: string): MeetingSyncConfigError | null {
  if (status === 401) {
    return new MeetingSyncConfigError("notion_key_rejected", "Notion refused the key. Save a working Notion integration token under Integrations, then check again.");
  }
  if (status === 403 || status === 404) {
    return new MeetingSyncConfigError("notion_database_not_found", "Notion cannot find the meetings database with this key. Check the database link under Integrations, and share the database with your Notion integration (in Notion: the database's menu, Connections).");
  }
  if (status === 400) {
    return new MeetingSyncConfigError("notion_database_invalid", "Notion did not accept the meetings database id: " + notionMessage.slice(0, 200));
  }
  return null;
}

export function titleProp(props: Record<string, NotionProp>): NotionProp | undefined {
  if ("Meeting name" in props) {
    return props["Meeting name"];
  }
  for (const key of Object.keys(props)) {
    if (props[key].type === "title") {
      return props[key];
    }
  }
  return undefined;
}

export async function meetingSyncToken(sb: SupabaseClient): Promise<string> {
  const token = await getIntegrationSecret(sb, "notion", "token");
  if (!token) {
    throw new MeetingSyncConfigError(
      "notion_key_missing",
      "No Notion key is saved. Create an integration in Notion and save its token under Integrations, Notion.",
    );
  }
  return token;
}

/** Request override, then Integrations (or the NOTION_MEETING_NOTES_DB_ID secret), then the built-in default. */
export async function meetingDatabaseId(sb: SupabaseClient, override?: string | null): Promise<string> {
  const raw = override || await getIntegrationSecret(sb, "notion", "meetings_database") || MEETING_NOTES_DB_ID_DEFAULT;
  if (!raw) {
    throw new MeetingSyncConfigError(
      "notion_database_missing",
      "No meetings database is chosen. Paste the link of your Notion meetings database under Integrations, Notion.",
    );
  }
  const id = parseNotionDatabaseId(raw);
  if (!id) {
    throw new MeetingSyncConfigError(
      "notion_database_invalid",
      "The meetings database under Integrations, Notion is not a Notion database link or id. Open the database as a full page in Notion and copy its link.",
    );
  }
  return id;
}

/** Reads the database's columns once. Throws MeetingSyncConfigError when the sync could not work with it. */
export async function checkMeetingDatabase(token: string, databaseId: string): Promise<void> {
  const res = await retrieveDatabase(token, databaseId);
  if (!res.ok) {
    throw notionAccessError(res.status, res.message) ??
      new Error(`notion_database_failed ${res.status}: ${res.message.slice(0, 300)}`);
  }
  const problem = meetingDatabaseProblem(res.properties);
  if (problem) throw new MeetingSyncConfigError("notion_columns", problem);
}

/** The notes belong to the first admin. Until setup has made that person, every save fails on the owner key. */
export async function requireInstallOwner(sb: SupabaseClient): Promise<void> {
  const { data, error } = await sb.rpc("notion_meeting_sync_owner_ready");
  if (error) throw new Error(`notion_meeting_sync_owner_ready: ${error.message}`);
  if (data !== true) {
    throw new MeetingSyncConfigError(
      "setup_required",
      "This install has no first admin yet, so no meeting can be saved. Run: node scripts/setup.mjs",
    );
  }
}
