import { getEntity, normalizeEntityTable } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  ARCHIVE_FIELD,
  CRUD_TABLES,
  applyOneField,
  isCrudTable,
} from "@/lib/api/entityWrite";

/** GET /cockpit/api/entities/:table/:id — Edge entity_get parity. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ table: string; id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { table, id } = await ctx.params;
  try {
    const entity = await getEntity(auth.sb, table, id);
    return jsonOk({ ok: true, ...entity });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "not_found") return jsonErr(msg, 404);
    if (msg.includes("required")) return jsonErr(msg, 400);
    return jsonErr(msg, 500);
  }
}

/**
 * PATCH /cockpit/api/entities/:table/:id — DB-direct field write (W3-A
 * Cockpit CRUD). Each changed field goes through cb-main `apply_field_write`
 * individually (session JWT, RLS-gated) so one bad/protected field never
 * blocks the rest — see per-field `results[]` in the response. Provenance src
 * is ALWAYS 'human' from this route.
 *
 * Body: { fields: Record<string, unknown> } — DB column names; an FK column
 * may be `{ slug: "acme-corp" }` instead of a raw uuid.
 */
export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ table: string; id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { table: rawTable, id } = await ctx.params;
  const table = normalizeEntityTable(rawTable);
  if (!table || !isCrudTable(table)) {
    return jsonErr(
      `table "${rawTable}" does not support field writes — allowed: ${CRUD_TABLES.join(", ")}`,
      400,
    );
  }
  if (!id?.trim()) return jsonErr("id is required", 400);

  const body = await readJson<{ fields?: Record<string, unknown> }>(request);
  if (
    !body ||
    !body.fields ||
    typeof body.fields !== "object" ||
    Array.isArray(body.fields) ||
    Object.keys(body.fields).length === 0
  ) {
    return jsonErr("fields object with at least one entry is required", 400);
  }

  const results = [];
  for (const [field, value] of Object.entries(body.fields)) {
    results.push(
      await applyOneField(auth.sb, table, id.trim(), auth.user.id, field, value),
    );
  }

  const allFailed = results.every((r) => !r.applied);
  return jsonOk(
    { ok: !allFailed, table, id: id.trim(), results },
    { status: allFailed ? 400 : 200 },
  );
}

/**
 * DELETE /cockpit/api/entities/:table/:id — soft-archive, NOT a hard delete.
 * Writes the table's terminal/archival status value (see
 * `lib/api/entityWrite.ts` ARCHIVE_FIELD for the per-table CHECK-constraint
 * rationale) through `apply_field_write`. Tables with no neutral archival
 * value in their CHECK (deals — status is open|won|lost|stalled, every value
 * asserts a real sales outcome) return 501 rather than inventing one.
 */
export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ table: string; id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { table: rawTable, id } = await ctx.params;
  const table = normalizeEntityTable(rawTable);
  if (!table || !isCrudTable(table)) {
    return jsonErr(
      `table "${rawTable}" does not support archive — allowed: ${CRUD_TABLES.join(", ")}`,
      400,
    );
  }
  if (!id?.trim()) return jsonErr("id is required", 400);

  const archive = ARCHIVE_FIELD[table];
  if (!archive) {
    return jsonErr(
      `no archive semantics for "${table}" — its status CHECK has no neutral ` +
        `"archived" value without asserting a business outcome (e.g. deals.status ` +
        `is open|won|lost|stalled). Set the field explicitly via PATCH instead of deleting.`,
      501,
    );
  }

  const result = await applyOneField(
    auth.sb,
    table,
    id.trim(),
    auth.user.id,
    archive.field,
    archive.value,
  );
  if (!result.applied) {
    return jsonErr(result.error || result.reason || "archive write did not apply", 400);
  }
  return jsonOk({ ok: true, table, id: id.trim(), archived_via: archive, result });
}
