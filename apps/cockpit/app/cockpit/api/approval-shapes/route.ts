import type { ApprovalEntityShape, ApprovalTypeContract } from "@/lib/approvalShapes";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

/** GET /cockpit/api/approval-shapes — contracts + entity shapes. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const [contracts, shapes] = await Promise.all([
      auth.sb
        .from("approval_type_contracts")
        .select(
          "item_type, contract_version, on_approve_kind, required_fields, enforced_fields, minted_by, notes, active",
        )
        .order("item_type"),
      auth.sb
        .from("approval_entity_shapes")
        .select(
          "item_type, entity_table, contract_version, required_fields, allowed_fields, field_types, enum_values, defaults, fk_fields, notes, active, updated_at",
        )
        .order("item_type")
        .order("entity_table"),
    ]);
    if (contracts.error) throw new Error(contracts.error.message);
    if (shapes.error) throw new Error(shapes.error.message);
    return jsonOk({
      ok: true,
      contracts: (contracts.data ?? []) as ApprovalTypeContract[],
      shapes: (shapes.data ?? []) as ApprovalEntityShape[],
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type PatchBody = {
  item_type?: string;
  entity_table?: string;
  contract_version?: number;
  required_fields?: unknown;
  allowed_fields?: unknown;
  enum_values?: unknown;
  fk_fields?: unknown;
  notes?: string | null;
  active?: boolean;
};

/** PATCH /cockpit/api/approval-shapes — write one shape row (the operator, writable). */
export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<PatchBody>(request);
  const itemType = body?.item_type?.trim() || "";
  const entityTable = body?.entity_table?.trim() || "";
  const version = Number(body?.contract_version ?? 1);
  if (!itemType || !entityTable) return jsonErr("item_type and entity_table required");

  const patch: Record<string, unknown> = {};
  if (body?.required_fields !== undefined) patch.required_fields = body.required_fields;
  if (body?.allowed_fields !== undefined) patch.allowed_fields = body.allowed_fields;
  if (body?.enum_values !== undefined) patch.enum_values = body.enum_values;
  if (body?.fk_fields !== undefined) patch.fk_fields = body.fk_fields;
  if (body?.notes !== undefined) patch.notes = body.notes;
  if (typeof body?.active === "boolean") patch.active = body.active;
  if (!Object.keys(patch).length) return jsonErr("nothing to update");

  try {
    const { data, error } = await auth.sb
      .from("approval_entity_shapes")
      .update(patch)
      .eq("item_type", itemType)
      .eq("entity_table", entityTable)
      .eq("contract_version", version)
      .select(
        "item_type, entity_table, contract_version, required_fields, allowed_fields, field_types, enum_values, defaults, fk_fields, notes, active, updated_at",
      )
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return jsonErr("shape row not found", 404);
    return jsonOk({ ok: true, shape: data as ApprovalEntityShape });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 400);
  }
}
