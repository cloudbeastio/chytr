"use client";

import type { ReactNode } from "react";
import { canOpenEntityTable, useEntityDrawerOptional } from "@/components/EntityDrawer";
import { deepLinkPath } from "@/lib/deepLink";
import { tableNoun } from "@/lib/navPrefs";

/**
 * EntityRef (T#######, design §4.1) — **every reference to a record is a link**.
 *
 * The rule this component exists to enforce: a record name in Cockpit is never
 * plain text, never a link to a generic list page, and never a raw uuid.
 *
 * - Click → `openEntity(table, id)` pushes the drawer (no navigation).
 * - Cmd/Ctrl-click, middle-click, "open in new tab" → the real `href`
 *   (`deepLinkPath`) works natively, because this renders an `<a>`.
 * - An external target (GitHub, wiki, a cloud session) is a *secondary* ↗ icon
 *   beside the in-app link — never the only way to reach the record.
 *
 * It degrades to plain text when there is no drawer provider or no usable id,
 * so it is safe to drop into any row without a conditional at the call site.
 * `AgentLink` was the single-type ancestor of this component (T#######).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One glyph per record family — a cheap type cue that survives dark mode. */
const GLYPH: Record<string, string> = {
  tasks: "☑",
  work_items: "⚙",
  approvals: "✓",
  pull_requests: "⑂",
  comments: "💬",
  files: "📎",
  agent_runtimes: "🤖",
  projects: "🗂",
  users: "👤",
  ops_jobs: "⏱",
  skills: "📘",
  workflows: "⇶",
  charters: "🎯",
  metric_catalog: "📈",
  accounts: "🏢",
  contacts: "👤",
  deals: "💰",
  campaigns: "📣",
  products: "📦",
  icp_profiles: "🎯",
  territories: "🗺",
  cases: "🎫",
  engagement_outcomes: "🏁",
  activities: "🗓",
  calendar_events: "🗓",
  marketing_assets: "🖼",
  marketing_content_items: "📝",
};

export function entityGlyph(table: string): string {
  return GLYPH[table] || "•";
}

/**
 * Last-resort label when a call site genuinely has only an id. Prefer passing
 * a real `label` — this exists so a missing name degrades to "Task 4f2a1c9d"
 * rather than a bare uuid, never as a licence to skip the lookup.
 */
export function fallbackLabel(table: string, id: string): string {
  const raw = String(id || "").trim();
  if (!raw) return tableNoun(table);
  if (UUID_RE.test(raw)) return `${tableNoun(table)} ${raw.slice(0, 8)}`;
  return raw;
}

export type EntityRefProps = {
  table: string;
  id: string | null | undefined;
  /** The record's name / short_id. Falls back to `fallbackLabel` when absent. */
  label?: ReactNode;
  /** Secondary external target (GitHub PR, wiki page, cloud session). */
  externalHref?: string | null;
  externalTitle?: string;
  /** Hide the type glyph (inside a group whose header already names the type). */
  noGlyph?: boolean;
  className?: string;
  /** Extra chip rendered after the label (status, relative time). */
  trailing?: ReactNode;
  onOpen?: () => void;
};

export function EntityRef({
  table,
  id,
  label,
  externalHref,
  externalTitle,
  noGlyph,
  className,
  trailing,
  onOpen,
}: EntityRefProps) {
  const drawer = useEntityDrawerOptional();
  const rid = typeof id === "string" ? id.trim() : "";
  const text = label ?? (rid ? fallbackLabel(table, rid) : tableNoun(table));
  const glyph = noGlyph ? null : (
    <span className="entity-ref-glyph" aria-hidden="true">
      {entityGlyph(table)}
    </span>
  );

  const external = externalHref ? (
    <a
      className="entity-ref-ext"
      href={externalHref}
      target="_blank"
      rel="noreferrer"
      title={externalTitle || "Open externally"}
      onClick={(e) => e.stopPropagation()}
    >
      ↗
    </a>
  ) : null;

  // No drawer (isolated render), no id, or a type with no drawer body: plain
  // text, plus the external escape hatch when there is one. A link that opens
  // nothing would just be a new kind of dead end. Never swallow the label.
  if (!rid || !drawer || !canOpenEntityTable(table)) {
    return (
      <span className={className ? `entity-ref ${className}` : "entity-ref"}>
        {glyph}
        <span className="entity-ref-label">{text}</span>
        {trailing}
        {external}
      </span>
    );
  }

  return (
    <span className={className ? `entity-ref ${className}` : "entity-ref"}>
      {glyph}
      <a
        className="entity-ref-link"
        href={deepLinkPath(table, rid)}
        data-testid="entity-ref"
        data-table={table}
        title={`Open ${tableNoun(table).toLowerCase()}`}
        onClick={(e) => {
          // Let the browser handle new-tab/new-window intents natively.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          drawer.openEntity(table, rid);
          onOpen?.();
        }}
      >
        {text}
      </a>
      {trailing}
      {external}
    </span>
  );
}

/**
 * `RelatedChips`' successor for a bare list of refs. Kept separate from
 * `RelatedPanel` so a drawer body that just needs "these three records" does
 * not have to adopt the whole grouped layout.
 */
export function EntityRefList({
  refs,
  empty,
}: {
  refs: Array<{ table: string; id: string; label?: ReactNode; externalHref?: string | null }>;
  empty?: ReactNode;
}) {
  if (!refs.length) return empty ? <>{empty}</> : null;
  return (
    <span className="entity-ref-list">
      {refs.map((r, i) => (
        <EntityRef
          key={`${r.table}:${r.id}:${i}`}
          table={r.table}
          id={r.id}
          label={r.label}
          externalHref={r.externalHref}
        />
      ))}
    </span>
  );
}
