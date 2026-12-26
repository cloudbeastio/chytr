"use client";

import { useCallback, useEffect, useState } from "react";
import { DeskApprovalRows } from "@/components/DeskApprovalRows";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import type { DeskApproval } from "@/lib/approvalsByDesk";
import { TbFold } from "@/components/TbFold";

/** Task drawer: ALL approvals linked to the task — any type, any status
 * (pending / approved / rejected / deferred), newest first (T#######). */
export function TaskApprovals({ taskId }: { taskId: string }) {
  const [rows, setRows] = useState<DeskApproval[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ approvals: DeskApproval[] }>(
        `/cockpit/api/tasks/${taskId}/approvals`,
      );
      setRows(res.approvals);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  // T#######: drawer Refresh refetches this panel in place.
  useOnDrawerRefresh(() => load());

  return (
    <TbFold
      testId="task-approvals"
      title={<>Approvals{rows ? ` (${rows.length})` : ""}</>}
    >
      {error ? <p className="binding-bad">{error}</p> : null}
      {rows ? (
        <DeskApprovalRows
          rows={rows}
          empty="No approvals linked."
          showTask={false}
          onChanged={() => void load()}
        />
      ) : error ? null : (
        <p className="muted dash-empty">Loading…</p>
      )}
    </TbFold>
  );
}
