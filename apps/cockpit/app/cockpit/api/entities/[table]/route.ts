import { CRUD_TABLES, isCrudTable, resolveCreateFields } from "@/lib/api/entityWrite";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { normalizeEntityTable } from "@/lib/cbmainOps";

/**
 * POST /cockpit/api/entities/:table — DB-direct create (W3-A Cockpit CRUD).
 * Calls cb-main `entity_create` under the caller's session JWT (RLS owner-CRUD
 * policies gate it; never a PAT/service key). Provenance src is ALWAYS
 * 'human' from this route.
 *
 * Body: { fields: Record<string, unknown>, slug?: string }
 * `fields` are DB column names (see lib/entityDbFields.ts per table). An FK
 * column may be supplied as `{ slug: "acme-corp" }` instead of a raw uuid —
 * resolved against that table's `slug` column server-side.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ table: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { table: rawTable } = await ctx.params;
  const table = normalizeEntityTable(rawTable);
  if (!table || !isCrudTable(table)) {
    return jsonErr(
      `table "${rawTable}" does not support create — allowed: ${CRUD_TABLES.join(", ")}`,
      400,
    );
  }

  const body = await readJson<{ fields?: Record<string, unknown>; slug?: string }>(
    request,
  );
  if (!body || !body.fields || typeof body.fields !== "object" || Array.isArray(body.fields)) {
    return jsonErr("fields object is required", 400);
  }

  const { fields, errors } = await resolveCreateFields(auth.sb, body.fields);
  if (Object.keys(errors).length > 0) {
    return jsonErr(`unresolved field(s): ${JSON.stringify(errors)}`, 400);
  }
  if (body.slug && typeof body.slug === "string" && body.slug.trim()) {
    fields.slug = body.slug.trim();
  }
  if (Object.keys(fields).length === 0) {
    return jsonErr("no fields to create", 400);
  }

  try {
    const { data, error } = await auth.sb.rpc("entity_create", {
      p_table: table,
      p_fields: fields,
      p_src: "human",
      p_actor: auth.user.id,
    });
    if (error) throw new Error(error.message);
    return jsonOk({ ok: true, ...(data as Record<string, unknown>) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Duplicate-email conflict: name the contact that already holds the email
    // instead of surfacing the raw constraint name.
    if (table === "contacts" && msg.includes("contacts_owner_email_canonical_uk")) {
      const email = String(fields.email ?? "").trim();
      if (email) {
        const { data: dupe } = await auth.sb
          .from("contacts")
          .select("id, slug, full_name, email, title")
          .ilike("email", email)
          .limit(1)
          .maybeSingle();
        if (dupe) {
          return jsonErr(
            `A contact with this email already exists: ${dupe.full_name || dupe.slug} (${dupe.email})` +
              (dupe.title ? ` — ${dupe.title}` : ""),
            409,
          );
        }
      }
      return jsonErr("A contact with this email already exists.", 409);
    }
    // entity_create RAISEs on a taken slug, an unknown column, a protected
    // column, or a bad type-cast — all caller-facing, not server errors.
    return jsonErr(msg, 400);
  }
}
