/**
 * Helpers for MCP approval_create when the card is an entity mint.
 * Shape is also enforced by approvals_apply_entity_shape on INSERT.
 * This layer: build the on_approve envelope, refuse a remint of a
 * same-name rejected thin contact, attach prior_decisions.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const CREATE_TYPES = new Set(["graph_entity_create", "project_create"]);
const UPDATE_TYPES = new Set(["graph_entity_update"]);

export function isEntityMintType(itemType: string): boolean {
  return CREATE_TYPES.has(itemType) || UPDATE_TYPES.has(itemType);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function contactName(fields: Record<string, unknown>): string {
  const full = typeof fields.full_name === "string" ? fields.full_name.trim() : "";
  if (full) return full;
  const first = typeof fields.first_name === "string" ? fields.first_name.trim() : "";
  const last = typeof fields.last_name === "string" ? fields.last_name.trim() : "";
  return `${first} ${last}`.trim();
}

function isThinContact(fields: Record<string, unknown>): boolean {
  const name = contactName(fields);
  if (!name) return false;
  const tokens = name.split(/\s+/).filter(Boolean);
  const email = typeof fields.email === "string" ? fields.email.trim() : "";
  const account = fields.account_id;
  return tokens.length === 1 && !email && (account == null || account === "");
}

export function buildOnApprove(args: Record<string, unknown>): Record<string, unknown> | null {
  const explicit = asRecord(args.on_approve);
  const table = typeof args.table === "string" ? args.table.trim() : "";
  const fields = asRecord(args.fields);
  if (explicit && table && fields) {
    const exTable = typeof explicit.table === "string" ? explicit.table : "";
    if (exTable && exTable !== table) {
      throw new Error("approval_create: on_approve.table and table must agree");
    }
  }
  if (explicit) {
    if (table && !explicit.table) explicit.table = table;
    if (fields && !explicit.fields) explicit.fields = fields;
    return explicit;
  }
  if (table && fields) {
    const itemType = String(args.item_type ?? "graph_entity_create");
    return {
      kind: UPDATE_TYPES.has(itemType) ? "entity_update" : "entity_create",
      table,
      fields,
      src: "agent",
    };
  }
  return null;
}

export async function attachPriorCreateDecisions(
  sb: SupabaseClient,
  itemType: string,
  onApprove: Record<string, unknown>,
  metadata: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!CREATE_TYPES.has(itemType)) return metadata;
  if (onApprove.kind !== "entity_create") return metadata;
  const table = typeof onApprove.table === "string" ? onApprove.table : "";
  const fields = asRecord(onApprove.fields);
  if (!fields || table !== "contacts") return metadata;

  const name = contactName(fields);
  if (!name) return metadata;

  const { data, error } = await sb
    .from("approvals")
    .select("id, title, status, decided_at, on_approve, metadata")
    .eq("item_type", "graph_entity_create")
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) {
    metadata.prior_decisions_error = error.message;
    return metadata;
  }

  const needle = name.toLowerCase();
  const matches: Array<Record<string, unknown>> = [];
  for (const row of data ?? []) {
    const oa = asRecord(row.on_approve);
    const f = asRecord(oa?.fields);
    const priorName = f ? contactName(f) : "";
    const title = typeof row.title === "string" ? row.title : "";
    if (
      priorName.toLowerCase() === needle ||
      title.toLowerCase().includes(needle)
    ) {
      matches.push({
        id: row.id,
        title: row.title,
        status: row.status,
        decided_at: row.decided_at,
        name: priorName || title,
      });
    }
    if (matches.length >= 8) break;
  }

  if (matches.length) metadata.prior_decisions = matches;

  const rejected = matches.find((m) => m.status === "rejected");
  if (rejected && isThinContact(fields)) {
    throw new Error(
      `approval_create: prior reject for contact "${name}" (${rejected.id}). Do not remint — reuse or ask the operator.`,
    );
  }

  if (isThinContact(fields) && !String(fields.lifecycle_stage || "").toLowerCase().includes("needs")) {
    fields.lifecycle_stage = "needs-review";
    onApprove.fields = fields;
  }

  return metadata;
}

export function requireTypedCreateShape(
  itemType: string,
  onApprove: Record<string, unknown> | null,
): void {
  if (!isEntityMintType(itemType)) return;
  if (!onApprove || !onApprove.table || !asRecord(onApprove.fields)) {
    throw new Error(
      `approval_create: ${itemType} requires on_approve (or table+fields). Do not mint item_type=manual for a create.`,
    );
  }
  const kind = String(onApprove.kind || "");
  const expect = UPDATE_TYPES.has(itemType) ? "entity_update" : "entity_create";
  if (kind && kind !== expect) {
    throw new Error(`approval_create: on_approve.kind must be ${expect} for ${itemType}`);
  }
  onApprove.kind = expect;
}
