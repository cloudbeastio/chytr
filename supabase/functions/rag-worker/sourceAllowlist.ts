// rag-worker source allowlist — pure, import-free (unit-tested under plain Node).
//
// A queue job names a (schema, table) and, for upserts, a `content_fn` that the
// worker calls as an RPC with the service role. Shape-checking the name is not
// enough: any RPC in the schema matches /^[a-zA-Z0-9_]+$/. The only legal values
// are the rows of public.rag_source_registry.

export type RagRegistryRow = {
  source_schema?: string | null;
  source_table?: string | null;
  content_fn?: string | null;
};

export type RagSourceCheck =
  | { ok: true; contentFn: string }
  | { ok: false; reason: "source_not_registered" | "content_fn_not_registered" };

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function buildRagAllowlist(rows: readonly RagRegistryRow[] | null | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rows ?? []) {
    const schema = String(r?.source_schema ?? "");
    const table = String(r?.source_table ?? "");
    const fn = String(r?.content_fn ?? "");
    if (!IDENT.test(schema) || !IDENT.test(table) || !IDENT.test(fn)) continue;
    m.set(`${schema}.${table}`, fn);
  }
  return m;
}

/**
 * `delete` needs only a registered (schema, table). Anything else also needs the
 * job's content_fn to be EXACTLY the one registered for that source.
 */
export function checkRagSource(
  allow: ReadonlyMap<string, string>,
  job: { schema: string; table: string; op: string; contentFn: string },
): RagSourceCheck {
  const registered = allow.get(`${job.schema}.${job.table}`);
  if (registered === undefined) return { ok: false, reason: "source_not_registered" };
  if (job.op === "delete") return { ok: true, contentFn: registered };
  if (!job.contentFn || job.contentFn !== registered) {
    return { ok: false, reason: "content_fn_not_registered" };
  }
  return { ok: true, contentFn: registered };
}
