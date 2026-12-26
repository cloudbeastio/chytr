/** Goals / charter types — T#######. Catalog + charters are DB-SoT; UI never fabricates a zero for not_yet_available. */

export const GOALS_ROLES = ["CoS", "CRO", "COO", "CPO", "CCO"] as const;
export const CHARTER_SCOPES = ["company", ...GOALS_ROLES] as const;
export const CHARTER_PERIODS = ["week", "month", "quarter"] as const;
export const CHARTER_SECTION_KINDS = ["vision", "values", "methods", "obstacles"] as const;

export type GoalsRole = (typeof GOALS_ROLES)[number];
export type CharterScope = (typeof CHARTER_SCOPES)[number];
export type CharterPeriod = (typeof CHARTER_PERIODS)[number];
export type CharterSectionKind = (typeof CHARTER_SECTION_KINDS)[number];

export type MetricAvailability = "available" | "not_yet_available";

export type MetricCatalogItem = {
  key: string;
  version: number;
  name: string;
  owning_role: GoalsRole;
  source_tables: string[];
  unit: string;
  direction: "up" | "down";
  kind: string;
  filter_schema: Record<string, unknown>;
  drilldown_note: string | null;
  availability: MetricAvailability;
  blocked_reason: string | null;
  provisional: boolean;
  provisional_note: string | null;
};

export type MetricQueryResult = {
  ok: boolean;
  key?: string;
  version?: number;
  availability?: MetricAvailability;
  blocked_reason?: string | null;
  name?: string;
  unit?: string;
  direction?: string;
  value?: number | null;
  unconfirmed_count?: number | null;
  confirmed_count?: number | null;
  provisional?: boolean;
  provisional_note?: string | null;
  detail?: Record<string, unknown> | null;
  drilldown?: Record<string, unknown>[] | null;
  lookback_days?: number | null;
  generated_at?: string;
  error?: string;
};

export type CharterListItem = {
  id: string;
  slug: string;
  scope: CharterScope;
  version: number;
  status: "draft" | "published" | "archived";
  title: string;
  published_at: string | null;
  published_by: string | null;
  created_at: string;
  updated_at: string;
  /** Owning desk (projects.id). Null = not linked to a desk. */
  owning_project_id?: string | null;
  /** Desk-scoped listing only: how this desk relates to the charter. */
  link?: "owner" | "contributor";
};

export type CharterSection = {
  id: string;
  charter_id: string;
  kind: CharterSectionKind;
  sort_order: number;
  body: string;
};

export type CharterMeasure = {
  id: string;
  charter_id: string;
  metric_key: string;
  metric_version: number;
  filters: Record<string, unknown>;
  target: number | null;
  threshold: number | null;
  period: CharterPeriod;
  accountable_role: GoalsRole;
  sort_order: number;
  metric_value?: MetricQueryResult | null;
};

export type CharterDetail = {
  charter: CharterListItem;
  sections: CharterSection[];
  measures: CharterMeasure[];
  method_task_ids: string[];
  obstacle_task_ids: string[];
};

/** Render a metric value. never prints 0 for not_yet_available. */
export function formatMetricValue(result: MetricQueryResult | null | undefined): {
  text: string;
  kind: "value" | "empty" | "blocked" | "error";
} {
  if (!result) return { text: "—", kind: "empty" };
  if (result.ok === false) return { text: result.error || "error", kind: "error" };
  if (result.availability === "not_yet_available") {
    return { text: "not yet available", kind: "blocked" };
  }
  if (result.value == null) return { text: "—", kind: "empty" };
  const unit = result.unit === "percent" ? "%" : "";
  return { text: `${result.value}${unit}`, kind: "value" };
}

export type DeskMeasureStatus =
  | "on_track"
  | "off_track"
  | "no_target"
  | "no_data"
  | "not_yet_available"
  | "error";

/** One measure of a published charter as returned by desk_charters(). Optional keys may be absent (jsonb_strip_nulls). */
export type DeskMeasure = {
  id: string;
  metric_key: string;
  metric_version: number;
  period: CharterPeriod;
  accountable_role: GoalsRole;
  target?: number;
  threshold?: number;
  filters?: Record<string, unknown>;
  name?: string;
  unit?: string;
  value?: number;
  availability?: MetricAvailability;
  provisional?: boolean;
  status?: DeskMeasureStatus;
  generated_at?: string;
  error?: string;
};

export type DeskCharter = {
  id: string;
  slug: string;
  scope: CharterScope;
  version: number;
  status: "published";
  title: string;
  published_at?: string;
  owning_project_id?: string;
  link: "owner" | "contributor";
  sections?: { kind: CharterSectionKind; sort_order: number; body: string }[];
  measures?: DeskMeasure[];
};

export type DeskGoals = {
  ok: boolean;
  desk_id?: string;
  source_desk_id?: string;
  source_desk_name?: string;
  inherited?: boolean;
  charters?: DeskCharter[];
  error?: string;
  message?: string;
};

export const DESK_MEASURE_STATUS_LABEL: Record<DeskMeasureStatus, string> = {
  on_track: "On track",
  off_track: "Off track",
  no_target: "No target",
  no_data: "No data",
  not_yet_available: "Not yet available",
  error: "Error",
};

export function deskMeasureChipClass(status: DeskMeasureStatus | undefined): string {
  switch (status) {
    case "on_track":
      return "chip chip-ok";
    case "off_track":
      return "chip chip-crit";
    case "error":
      return "chip chip-warn";
    default:
      return "chip chip-off";
  }
}

export function formatDeskMeasureValue(m: DeskMeasure): string {
  if (m.availability === "not_yet_available" || m.status === "not_yet_available") return "not yet available";
  if (m.value == null) return "—";
  return `${m.value}${m.unit === "percent" ? "%" : ""}`;
}

export function formatDeskMeasureTarget(m: DeskMeasure): string {
  if (m.target == null) return "—";
  return `${m.target}${m.unit === "percent" ? "%" : ""}`;
}
