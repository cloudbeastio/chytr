import type { SupabaseClient } from "@supabase/supabase-js";

type WithParentId = {
  parent_id?: string | null;
};

/**
 * Attach parent_name for territory list cards so RelatedChips can label the
 * parent pill. cockpit_data ships parent_id only.
 */
export async function enrichTerritoryParents<T extends WithParentId>(
  sb: SupabaseClient,
  rows: T[],
): Promise<Array<T & { parent_name?: string | null }>> {
  if (!rows.length) return rows;

  const ids = new Set<string>();
  for (const r of rows) {
    if (typeof r.parent_id === "string" && r.parent_id) ids.add(r.parent_id);
  }
  if (ids.size === 0) {
    return rows.map((r) => ({ ...r, parent_name: null }));
  }

  const { data, error } = await sb
    .from("territories")
    .select("id,name")
    .in("id", [...ids]);
  if (error) {
    console.error("enrichTerritoryParents:", error.message);
    return rows.map((r) => ({ ...r, parent_name: null }));
  }

  const byId = new Map<string, string>();
  for (const t of data ?? []) {
    if (t?.id && t.name) byId.set(String(t.id), String(t.name));
  }

  return rows.map((r) => ({
    ...r,
    parent_name:
      typeof r.parent_id === "string" ? byId.get(r.parent_id) ?? null : null,
  }));
}
