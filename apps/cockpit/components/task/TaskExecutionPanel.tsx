"use client";

import { useState } from "react";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { TaskExecutionHeader } from "@/components/task/TaskExecutionHeader";
import { TaskOverviewTab } from "@/components/task/TaskOverviewTab";
import { TaskActivityTab } from "@/components/task/TaskActivityTab";
import { TaskDetailsTab } from "@/components/task/TaskDetailsTab";
import { TAB_LABELS } from "@/components/task/taskExecutionLabels";
import {
  useTaskExecutionReads,
  type TaskExecutionTabId,
} from "@/components/task/useTaskExecutionReads";
import type { PermittedAction } from "@/lib/execution/types";

type Props = {
  taskId: string;
  refreshKey?: number;
  busy?: boolean;
  onPrimaryAction?: (action: PermittedAction) => void;
  onCancel?: () => void;
  onOverride?: () => void;
  onClose?: () => void;
};

const TAB_OPTIONS: Array<{ id: TaskExecutionTabId; label: string }> = [
  { id: "overview", label: TAB_LABELS.overview },
  { id: "activity", label: TAB_LABELS.activity },
  { id: "details", label: TAB_LABELS.details },
];

export function TaskExecutionPanel({
  taskId,
  refreshKey = 0,
  busy,
  onPrimaryAction,
  onCancel,
  onOverride,
  onClose,
}: Props) {
  const [tab, setTab] = useState<TaskExecutionTabId>("overview");
  const reads = useTaskExecutionReads(taskId, refreshKey);
  const summary = reads.detail;

  return (
    <>
      {summary ? (
        <TaskExecutionHeader
          summary={summary}
          onPrimaryAction={onPrimaryAction}
          busy={busy}
        />
      ) : null}
      <ViewToggle value={tab} onChange={setTab} options={TAB_OPTIONS} label="Task sections" />
      {tab === "overview" ? (
        <TaskOverviewTab
          detail={reads.detail}
          loading={reads.detailLoading}
          error={reads.detailError}
        />
      ) : null}
      {tab === "activity" ? (
        <TaskActivityTab
          items={reads.historyItems}
          complete={reads.historyComplete}
          loading={reads.historyLoading}
          error={reads.historyError}
          onLoadMore={reads.historyCursor ? reads.loadMoreHistory : undefined}
        />
      ) : null}
      {tab === "details" ? (
        <TaskDetailsTab
          detail={reads.detail}
          loading={reads.detailLoading}
          error={reads.detailError}
          onCancel={onCancel}
          onOverride={onOverride}
          onClose={onClose}
          busy={busy}
        />
      ) : null}
    </>
  );
}