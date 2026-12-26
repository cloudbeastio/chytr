/**
 * Domains catalog (public.domains) — types + PURE helpers.
 *
 * Design: (internal design doc) (D5/D6/D8).
 * The catalog governs the DB task/project/comment/workflow-step wall ONLY. The
 * wiki account wall (LD|CB|shared|personal) stays literal in lib/domain.ts.
 *
 * Everything here is a plain function over the catalog array so server code and
 * tests can use it; the React provider/hook lives in components/DomainsProvider.tsx.
 * (This module is deliberately NOT "use client".)
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export type DomainRow = {
  code: string;
  label: string;
  initial: string | null;
  color: string; // '#rrggbb'
  archived: boolean;
  is_system: boolean;
  sort_order: number;
};

/** Fallback for unknown codes and the display-only "personal" value. */
export const DOMAIN_FALLBACK_COLOR = "var(--muted)";

/** Filter sentinels that can never be catalog codes. */
export const RESERVED_DOMAIN_CODES = ["all", "null"] as const;

export const DOMAIN_CODE_RE = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
export const DOMAIN_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sortDomains(rows: readonly DomainRow[]): DomainRow[] {
  return [...rows].sort(
    (a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code),
  );
}

export function domainByCode(
  catalog: readonly DomainRow[],
): Map<string, DomainRow> {
  return new Map(catalog.map((d) => [d.code, d]));
}

export function findDomain(
  catalog: readonly DomainRow[],
  code: string | null | undefined,
): DomainRow | undefined {
  if (!code) return undefined;
  return catalog.find((d) => d.code === code);
}

/** Inline color for a code; gray (var(--muted)) for unknown / personal / empty. */
export function domainColorIn(
  catalog: readonly DomainRow[],
  code: string | null | undefined,
): string {
  return findDomain(catalog, code)?.color || DOMAIN_FALLBACK_COLOR;
}

/** Display label; falls back to the raw code (or "—"). */
export function domainLabelIn(
  catalog: readonly DomainRow[],
  code: string | null | undefined,
): string {
  if (!code) return "—";
  return findDomain(catalog, code)?.label || code;
}

/** Chip letter; falls back to the code. */
export function domainInitialIn(
  catalog: readonly DomainRow[],
  code: string | null | undefined,
): string {
  if (!code) return "";
  const d = findDomain(catalog, code);
  return d?.initial || d?.code || code;
}

/**
 * What a create/edit picker offers: active domains ∪ {current value}.
 * The current-value carve-out means editing a row never silently drops its own
 * (possibly archived) value. Unknown `current` values are still carried through.
 */
export function activeDomainOptionsIn(
  catalog: readonly DomainRow[],
  currentValue?: string | null,
): string[] {
  const out = sortDomains(catalog.filter((d) => !d.archived)).map((d) => d.code);
  if (currentValue && !out.includes(currentValue)) out.push(currentValue);
  return out;
}

/** Filters offer every domain, archived included (old rows stay findable). */
export function allDomainOptionsIn(catalog: readonly DomainRow[]): string[] {
  return sortDomains(catalog).map((d) => d.code);
}

export function activeDomainsIn(catalog: readonly DomainRow[]): DomainRow[] {
  return sortDomains(catalog.filter((d) => !d.archived));
}

export function normalizeDomainRow(raw: unknown): DomainRow | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.code !== "string") return null;
  return {
    code: r.code,
    label: typeof r.label === "string" && r.label ? r.label : r.code,
    initial: typeof r.initial === "string" ? r.initial : null,
    color:
      typeof r.color === "string" && DOMAIN_COLOR_RE.test(r.color)
        ? r.color
        : DOMAIN_FALLBACK_COLOR,
    archived: Boolean(r.archived),
    is_system: Boolean(r.is_system),
    sort_order: typeof r.sort_order === "number" ? r.sort_order : 100,
  };
}

/* ---- Server-side wrappers (Supabase session client; RLS open read, writes via RPC) ---- */

type Sb = SupabaseClient;

/** RPC error with the Postgres code preserved (42501 = owner/admin gate). */
export class DomainAdminError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "DomainAdminError";
    this.code = code;
  }
}

export async function listDomains(
  sb: Sb,
  includeArchived = true,
): Promise<DomainRow[]> {
  let q = sb
    .from("domains")
    .select("code,label,initial,color,archived,is_system,sort_order")
    .order("sort_order", { ascending: true })
    .order("code", { ascending: true });
  if (!includeArchived) q = q.eq("archived", false);
  const { data, error } = await q;
  if (error) throw new DomainAdminError(error.message || "domains list failed", error.code);
  return (data ?? [])
    .map(normalizeDomainRow)
    .filter((d): d is DomainRow => d !== null);
}

export type DomainInput = {
  code: string;
  label: string;
  initial?: string | null;
  color: string;
  sort_order?: number;
};

export async function createDomain(sb: Sb, input: DomainInput): Promise<void> {
  const { error } = await sb.rpc("domain_create", {
    p_code: input.code,
    p_label: input.label,
    p_initial: input.initial ?? null,
    p_color: input.color,
    p_sort_order: input.sort_order ?? 100,
  });
  if (error) throw new DomainAdminError(error.message || "domain_create failed", error.code);
}

export async function updateDomain(sb: Sb, input: DomainInput): Promise<void> {
  const { error } = await sb.rpc("domain_update", {
    p_code: input.code,
    p_label: input.label,
    p_initial: input.initial ?? null,
    p_color: input.color,
    p_sort_order: input.sort_order ?? 100,
  });
  if (error) throw new DomainAdminError(error.message || "domain_update failed", error.code);
}

export async function setDomainArchived(
  sb: Sb,
  code: string,
  archived: boolean,
): Promise<void> {
  const { error } = await sb.rpc("domain_set_archived", {
    p_code: code,
    p_archived: archived,
  });
  if (error) {
    throw new DomainAdminError(error.message || "domain_set_archived failed", error.code);
  }
}

/**
 * Existence-only server check (archived is still valid — D5). Returns the
 * known codes so callers can build a clear 400 message.
 */
export async function domainCodeExists(
  sb: Sb,
  code: string,
): Promise<{ ok: boolean; codes: string[] }> {
  const rows = await listDomains(sb, true);
  const codes = rows.map((d) => d.code);
  return { ok: codes.includes(code), codes };
}
