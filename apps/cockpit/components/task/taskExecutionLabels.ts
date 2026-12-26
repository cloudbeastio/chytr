import type { TaskStage } from "@/lib/execution/types";

export const STAGE_LABEL: Record<TaskStage, string> = {
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  qa: "QA",
  review: "Review",
  stuck: "Stuck",
  done: "Done",
  cancelled: "Cancelled",
};

export const TAB_LABELS = {
  overview: "Overview",
  activity: "Activity",
  details: "Details",
} as const;