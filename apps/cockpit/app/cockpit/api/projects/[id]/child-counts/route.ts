import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  childKeyLabel,
  reconcileNarrowCounts,
  type NarrowChildCounts,
  type ProjectChildRow,
} from "@/lib/projectCleanup";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RegistryRow = {
  child_schema: string | null;
  child_table: string;
  id_column: string;
  type_column: string | null;
  type_literal: string | null;
  receipt_key: string;
  blocks_delete: boolean;
};

const num = (v: unknown): number =>
  typeof v === "number" ? v : Number.parseInt(String(v ?? 0), 10) || 0;

/**
 * GET /cockpit/api/projects/[id]/child-counts — what a merge, delete or
 * convert would actually move, per table.
 *
 * This is the ONE source the confirm dialogs quote (build spec item 5), and it
 * is `entity_merge_child_counts` — the registry-driven function the RPCs
 * themselves reparent and gate from — not `project_child_counts`.
 *
 * Why not `project_child_counts`: it returns six fixed counts, while
 * `entity_merge_child_registry` carries ten ACTIVE `projects` rows. The four it
 * has no column for (`activities`, `ops.job_definitions`, `file_links`,
 * `mentions`) are real children a merge really moves — CB Cockpit, for
 * instance, has 2 `ops.job_definitions` rows the narrow set reports as nothing
 * at all. A dialog built on the narrow set would tell the operator less would move than
 * will.
 *
 * Both are returned anyway, with a computed per-key `reconciliation`, so the
 * divergence is visible in the response rather than asserted in a comment.
 *
 * Zero-count keys are ABSENT from `entity_merge_child_counts`' receipt by
 * design (it only accumulates `v_n > 0`), so the rows below are assembled from
 * the registry and defaulted to 0 — otherwise "no row" and "zero" would render
 * identically and a reader could not tell a counted zero from an uncounted one.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  const projectId = id.trim();
  if (!UUID_RE.test(projectId)) return jsonErr("id must be a uuid", 400);

  try {
    const [registryRes, allRes, blockingRes, narrowRes] = await Promise.all([
      auth.sb
        .from("entity_merge_child_registry")
        .select(
          "child_schema, child_table, id_column, type_column, type_literal, receipt_key, blocks_delete",
        )
        .eq("record_table", "projects")
        .eq("active", true)
        .order("receipt_key"),
      auth.sb.rpc("entity_merge_child_counts", {
        p_record_table: "projects",
        p_id: projectId,
        p_blocking_only: false,
      }),
      auth.sb.rpc("entity_merge_child_counts", {
        p_record_table: "projects",
        p_id: projectId,
        p_blocking_only: true,
      }),
      auth.sb.rpc("project_child_counts", { p_project_id: projectId }),
    ]);

    if (registryRes.error) throw new Error(registryRes.error.message);
    if (allRes.error) throw new Error(allRes.error.message);
    if (blockingRes.error) throw new Error(blockingRes.error.message);
    // The narrow set is advisory here (it is the health block's source, and this
    // route reports it only to diff against the registry), so a failure to read
    // it must not deny the operator the dialog the registry can already fill.
    const narrow: NarrowChildCounts | null = narrowRes.error
      ? null
      : ((Array.isArray(narrowRes.data) ? narrowRes.data[0] : narrowRes.data) ??
        null);

    const registryCounts = (allRes.data ?? {}) as Record<string, unknown>;
    const blockingCounts = (blockingRes.data ?? {}) as Record<string, unknown>;
    const registry = (registryRes.data ?? []) as RegistryRow[];

    const rows: ProjectChildRow[] = registry.map((r) => ({
      key: r.receipt_key,
      label: childKeyLabel(r.receipt_key),
      table: `${r.child_schema || "public"}.${r.child_table}`,
      id_column: r.id_column,
      type_column: r.type_column,
      type_literal: r.type_literal,
      blocks_delete: r.blocks_delete,
      count: num(registryCounts[r.receipt_key]),
      error:
        typeof registryCounts[`${r.receipt_key}_error`] === "string"
          ? (registryCounts[`${r.receipt_key}_error`] as string)
          : null,
    }));

    return jsonOk({
      ok: true,
      project_id: projectId,
      rows,
      total: num(registryCounts._total),
      blocking_total: num(blockingCounts._total),
      registry_counts: registryCounts,
      registry_blocking_counts: blockingCounts,
      narrow_counts: narrow,
      reconciliation: reconcileNarrowCounts(registryCounts, narrow),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
