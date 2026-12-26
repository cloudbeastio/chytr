import { apiGet } from "@/lib/api/client";

/** Desk of one approval: its first-linked task's project (T####### grouping). */
export type DeskInfo = { project_id: string | null; desk_name: string };

export const NO_DESK: DeskInfo = { project_id: null, desk_name: "No desk" };

export function deskOf(map: Map<string, DeskInfo> | null, id: string): DeskInfo {
  return map?.get(id) ?? NO_DESK;
}

/**
 * Approval id → desk for every approval the session can see, from the existing
 * by-desk read (`include=all&waiting=include`). One approval appears once, under
 * its first-linked task's desk; anything unplaced is "No desk".
 */
export async function loadDeskMap(): Promise<{
  map: Map<string, DeskInfo>;
  desks: Array<{ project_id: string | null; desk_name: string }>;
}> {
  const res = await apiGet<{
    desks: { project_id: string | null; desk_name: string; approvals: { id: string }[] }[];
  }>("/cockpit/api/approvals/by-desk?include=all&waiting=include");
  const map = new Map<string, DeskInfo>();
  const desks: Array<{ project_id: string | null; desk_name: string }> = [];
  for (const g of res.desks || []) {
    desks.push({ project_id: g.project_id, desk_name: g.desk_name });
    for (const a of g.approvals) {
      if (!map.has(a.id)) map.set(a.id, { project_id: g.project_id, desk_name: g.desk_name });
    }
  }
  desks.sort((a, b) => a.desk_name.localeCompare(b.desk_name));
  return { map, desks };
}
