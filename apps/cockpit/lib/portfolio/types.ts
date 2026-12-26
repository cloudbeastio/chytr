/** Portfolio read types (T####### B1). Mirrors §3.3 `cockpit_portfolio_list` JSON. */

export const PORTFOLIO_HEALTH_LABELS = [
  "blocked",
  "at_risk",
  "on_track",
  "unknown",
] as const;

export type PortfolioHealthLabel = (typeof PORTFOLIO_HEALTH_LABELS)[number];

export const PORTFOLIO_HEALTH_REASONS = [
  "not_defined",
  "stale",
] as const;

export type PortfolioHealthReason = (typeof PORTFOLIO_HEALTH_REASONS)[number];

export type PortfolioFilters = {
  client_account_id?: string;
  lead_desk_id?: string;
  specialist_runtime_id?: string;
  due_after?: string;
  due_before?: string;
  needs_viewer_decision?: boolean;
  health?: PortfolioHealthLabel;
  classification?: string;
  include_closed?: boolean;
  q?: string;
};

export type PortfolioTotals = {
  open: number;
  blocked: number;
  at_risk: number;
  on_track: number;
  unknown: number;
};

export type PortfolioProjectRef = {
  id: string;
  name: string;
  type: string;
  classification: string;
};

export type PortfolioClientRef = {
  id: string;
  name: string;
};

export type PortfolioLeadDeskRef = {
  id: string;
  name: string;
};

export type PortfolioNextOutcome = {
  id: string;
  title: string;
  target_date: string | null;
};

export type PortfolioDeliverables = {
  required: number;
  accepted: number;
};

export type PortfolioHealth = {
  label: PortfolioHealthLabel | string;
  reason: string;
  record_ref: Record<string, unknown> | null;
  verified_at: string | null;
};

export type PortfolioDependencyItem = {
  project_id: string | null;
  project_name: string | null;
  outcome_id: string | null;
  outcome_title: string | null;
  task_id: string | null;
  restricted: boolean;
};

export type PortfolioDependencies = {
  waiting_on: PortfolioDependencyItem[];
  blocking: PortfolioDependencyItem[];
};

export type PortfolioPendingDecision = {
  approval_id: string;
  summary: string;
  approver_label: string | null;
  consequence: string | null;
};

export type PortfolioTopRisk = {
  escalation_id: string;
  age: string | null;
  resumed: boolean;
};

export type PortfolioRow = {
  project: PortfolioProjectRef;
  client: PortfolioClientRef | null;
  lead_desk: PortfolioLeadDeskRef | null;
  next_outcome: PortfolioNextOutcome | null;
  deliverables: PortfolioDeliverables;
  health: PortfolioHealth;
  dependencies: PortfolioDependencies;
  pending_decisions: PortfolioPendingDecision[];
  top_risk: PortfolioTopRisk | null;
  routes_missing: string[];
  open_tasks: number;
  blocked_tasks: number;
};

export type PortfolioListPayload = {
  totals: PortfolioTotals;
  rows: PortfolioRow[];
  next_cursor: string | null;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function bool(v: unknown): boolean {
  return v === true;
}

function parseProjectRef(v: unknown): PortfolioProjectRef | null {
  if (!isRecord(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  return {
    id,
    name: str(v.name) || "Untitled project",
    type: str(v.type),
    classification: str(v.classification),
  };
}

function parseClientRef(v: unknown): PortfolioClientRef | null {
  if (!isRecord(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  return { id, name: str(v.name) || "Client" };
}

function parseLeadDeskRef(v: unknown): PortfolioLeadDeskRef | null {
  if (!isRecord(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  return { id, name: str(v.name) || "Desk" };
}

function parseNextOutcome(v: unknown): PortfolioNextOutcome | null {
  if (!isRecord(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  return {
    id,
    title: str(v.title) || "Commitment",
    target_date: v.target_date == null ? null : str(v.target_date),
  };
}

function parseDeliverables(v: unknown): PortfolioDeliverables {
  if (!isRecord(v)) return { required: 0, accepted: 0 };
  return { required: num(v.required), accepted: num(v.accepted) };
}

function parseHealth(v: unknown): PortfolioHealth {
  if (!isRecord(v)) {
    return {
      label: "unknown",
      reason: "not_defined",
      record_ref: null,
      verified_at: null,
    };
  }
  const label = str(v.label) || "unknown";
  return {
    label,
    reason: str(v.reason) || "not_defined",
    record_ref: isRecord(v.record_ref) ? v.record_ref : null,
    verified_at: v.verified_at == null ? null : str(v.verified_at),
  };
}

function parseDependencyItem(v: unknown): PortfolioDependencyItem | null {
  if (!isRecord(v)) return null;
  return {
    project_id: v.project_id == null ? null : str(v.project_id),
    project_name: v.project_name == null ? null : str(v.project_name),
    outcome_id: v.outcome_id == null ? null : str(v.outcome_id),
    outcome_title: v.outcome_title == null ? null : str(v.outcome_title),
    task_id: v.task_id == null ? null : str(v.task_id),
    restricted: bool(v.restricted),
  };
}

function parseDependencies(v: unknown): PortfolioDependencies {
  if (!isRecord(v)) {
    return { waiting_on: [], blocking: [] };
  }
  const waiting_on: PortfolioDependencyItem[] = [];
  const blocking: PortfolioDependencyItem[] = [];
  if (Array.isArray(v.waiting_on)) {
    for (const row of v.waiting_on) {
      const p = parseDependencyItem(row);
      if (p) waiting_on.push(p);
    }
  }
  if (Array.isArray(v.blocking)) {
    for (const row of v.blocking) {
      const p = parseDependencyItem(row);
      if (p) blocking.push(p);
    }
  }
  return { waiting_on, blocking };
}

function parsePendingDecisions(v: unknown): PortfolioPendingDecision[] {
  if (!Array.isArray(v)) return [];
  const out: PortfolioPendingDecision[] = [];
  for (const row of v) {
    if (!isRecord(row)) continue;
    const approval_id = str(row.approval_id);
    if (!approval_id) continue;
    out.push({
      approval_id,
      summary: str(row.summary),
      approver_label:
        row.approver_label == null ? null : str(row.approver_label),
      consequence: row.consequence == null ? null : str(row.consequence),
    });
  }
  return out;
}

function parseTopRisk(v: unknown): PortfolioTopRisk | null {
  if (!isRecord(v)) return null;
  const escalation_id = str(v.escalation_id);
  if (!escalation_id) return null;
  return {
    escalation_id,
    age: v.age == null ? null : str(v.age),
    resumed: bool(v.resumed),
  };
}

function parseRoutesMissing(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

function parseRow(v: unknown): PortfolioRow | null {
  if (!isRecord(v)) return null;
  const project = parseProjectRef(v.project);
  if (!project) return null;
  return {
    project,
    client: parseClientRef(v.client),
    lead_desk: parseLeadDeskRef(v.lead_desk),
    next_outcome: parseNextOutcome(v.next_outcome),
    deliverables: parseDeliverables(v.deliverables),
    health: parseHealth(v.health),
    dependencies: parseDependencies(v.dependencies),
    pending_decisions: parsePendingDecisions(v.pending_decisions),
    top_risk: parseTopRisk(v.top_risk),
    routes_missing: parseRoutesMissing(v.routes_missing),
    open_tasks: num(v.open_tasks),
    blocked_tasks: num(v.blocked_tasks),
  };
}

function parseTotals(v: unknown): PortfolioTotals {
  if (!isRecord(v)) {
    return { open: 0, blocked: 0, at_risk: 0, on_track: 0, unknown: 0 };
  }
  return {
    open: num(v.open),
    blocked: num(v.blocked),
    at_risk: num(v.at_risk),
    on_track: num(v.on_track),
    unknown: num(v.unknown),
  };
}

export function emptyPortfolioPayload(): PortfolioListPayload {
  return {
    totals: parseTotals(null),
    rows: [],
    next_cursor: null,
  };
}

/** Tolerant parse of `cockpit_portfolio_list` JSON (§3.3). */
export function parsePortfolioListPayload(
  raw: unknown,
): PortfolioListPayload | null {
  if (!isRecord(raw)) return null;
  const rows: PortfolioRow[] = [];
  if (Array.isArray(raw.rows)) {
    for (const row of raw.rows) {
      const p = parseRow(row);
      if (p) rows.push(p);
    }
  }
  return {
    totals: parseTotals(raw.totals),
    rows,
    next_cursor:
      raw.next_cursor == null || raw.next_cursor === ""
        ? null
        : str(raw.next_cursor),
  };
}

export function normalizePortfolioHealthLabel(
  label: string,
): PortfolioHealthLabel | "unknown" {
  const s = label.trim().toLowerCase();
  if ((PORTFOLIO_HEALTH_LABELS as readonly string[]).includes(s)) {
    return s as PortfolioHealthLabel;
  }
  return "unknown";
}