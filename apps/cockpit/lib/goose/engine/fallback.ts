// Goose fallback (T####### spec item 23, design §5.2): when the model call fails, answer with
// plain search results and say why. Reads only through the injected actor-bound reader.
import type { ActorRpc, GooseTouched } from "./actor";
import type { GooseDataParts } from "@/lib/goose/contracts";
import { fallbackText } from "./prompts";

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function asRows(v: unknown): Record<string, unknown>[] {
  const src = Array.isArray(v) ? v : asRecord(v).rows;
  return Array.isArray(src) ? src.filter((r) => r && typeof r === "object").map(asRecord) : [];
}
function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Short single-line reason from an unknown error. Never carries a key. */
export function errorReason(err: unknown): string {
  let msg = "";
  if (err instanceof Error) msg = err.message;
  else if (typeof err === "string") msg = err;
  else msg = text(asRecord(err).message);
  const status = asRecord(err).statusCode;
  if (typeof status === "number") msg = `HTTP ${status}: ${msg}`;
  msg = msg
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!msg) return "unknown error";
  return msg.length > 160 ? `${msg.slice(0, 157)}...` : msg;
}

const TYPE_TABLES: Record<string, string> = {
  account: "accounts",
  contact: "contacts",
  deal: "deals",
  project: "projects",
  campaign: "campaigns",
  task: "tasks",
  approval: "approvals",
  activity: "activities",
  note: "entity_notes",
};

export function typeToTable(type: string): string {
  const t = type.trim().toLowerCase();
  return TYPE_TABLES[t] ?? t;
}

export interface FallbackResult {
  data: GooseDataParts["fallback"];
  text: string;
  deniedUnknown: number;
  touched: GooseTouched[];
}

const DOMAIN_CODE_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

export async function runFallback(
  rpc: ActorRpc,
  input: { question: string; contextDomain: string | null; reason: string },
): Promise<FallbackResult> {
  const query = input.question.slice(0, 500);
  const [records, notes] = await Promise.all([
    rpc("goose_search_records", { p_query: query, p_types: null, p_context_domain: input.contextDomain, p_limit: 5 }).catch(
      () => null,
    ),
    rpc("goose_search_notes", {
      p_query: query,
      p_match_count: 5,
      p_source_ids: null,
      p_context_domain: input.contextDomain,
    }).catch(() => null),
  ]);

  const results: GooseDataParts["fallback"]["results"] = [];
  const touched: GooseTouched[] = [];
  const seen = new Set<string>();
  const add = (table: string, id: string, label: string, snippet: string, domain: unknown) => {
    const key = `${table}:${id}`;
    if (!table || !id || seen.has(key) || results.length >= 10) return;
    seen.add(key);
    results.push(snippet ? { table, id, label, snippet } : { table, id, label });
    touched.push({ table, id, domain: typeof domain === "string" && DOMAIN_CODE_RE.test(domain) ? domain : null });
  };

  for (const row of asRows(records)) {
    add(typeToTable(text(row.type) || text(row.table)), text(row.id), text(row.label) || "(untitled)", text(row.sub), row.domain);
  }
  for (const row of asRows(notes)) {
    const table = text(row.source_table) || text(row.table);
    const body = text(row.snippet) || text(row.content) || text(row.chunk_text);
    add(table, text(row.source_id) || text(row.id), text(row.title) || text(row.label) || table, body.slice(0, 240), row.domain);
  }

  const denied = [records, notes].reduce<number>((sum, r) => {
    const n = asRecord(r).denied_unknown;
    return sum + (typeof n === "number" && Number.isFinite(n) ? n : 0);
  }, 0);

  return { data: { reason: input.reason, results }, text: fallbackText(input.reason), deniedUnknown: denied, touched };
}
