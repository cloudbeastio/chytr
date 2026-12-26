/**
 * Shared helpers for linking tasks to CRM entities (T#######).
 *
 * Links live in public.task_links (task_id, link_type, link_id text) — the same rows the
 * Cockpit task drawer already reads (apps/cockpit/app/cockpit/api/tasks/[id]/route.ts), so a
 * link written here shows on the task in the UI with no app change.
 *   account / deal / campaign : at most ONE per task (a new value replaces the old one)
 *   contact                   : a SET (contact_ids replaces the whole set)
 * Existence is verified before any write; nothing is created or merged here (human-gated
 * entity rules are untouched).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SINGLE_LINK_TYPES = ["account", "deal", "campaign"] as const;
const TABLE_FOR: Record<string, string> = {
  account: "accounts",
  contact: "contacts",
  deal: "deals",
  campaign: "campaigns",
};

export type EntityLinkPlan = {
  /** undefined = untouched, null = clear, string = set */
  single: Partial<Record<(typeof SINGLE_LINK_TYPES)[number], string | null>>;
  /** undefined = untouched, [] = clear all, [...] = replace the set */
  contacts?: string[];
};

function uuidOrThrow(v: unknown, label: string): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (!UUID_RE.test(s)) throw new Error(`${label} must be a uuid`);
  return s.toLowerCase();
}

/** Parse account_id / deal_id / campaign_id / contact_ids / related_entities from tool args. */
export function parseEntityLinkArgs(args: Record<string, unknown>): EntityLinkPlan {
  const plan: EntityLinkPlan = { single: {} };
  for (const t of SINGLE_LINK_TYPES) {
    const key = `${t}_id`;
    if (!(key in args)) continue;
    const v = args[key];
    plan.single[t] = v === null || (typeof v === "string" && v.trim() === "") ? null : uuidOrThrow(v, key);
  }
  if ("contact_ids" in args) {
    const v = args.contact_ids;
    if (v === null) plan.contacts = [];
    else if (!Array.isArray(v)) throw new Error("contact_ids must be an array of contact uuids");
    else plan.contacts = [...new Set(v.map((x) => uuidOrThrow(x, "contact_ids[]")))];
  }
  // Generic array form: [{entity_type: account|contact|deal|campaign, entity_id}] — additive
  // sugar over the typed fields (typed fields win on conflict).
  if (Array.isArray(args.related_entities)) {
    const extraContacts: string[] = [];
    for (const r of args.related_entities as Record<string, unknown>[]) {
      const type = String(r?.entity_type ?? "").trim();
      if (!(type in TABLE_FOR)) throw new Error("related_entities[].entity_type must be account|contact|deal|campaign");
      const id = uuidOrThrow(r?.entity_id, "related_entities[].entity_id");
      if (type === "contact") extraContacts.push(id);
      else {
        const t = type as (typeof SINGLE_LINK_TYPES)[number];
        if (plan.single[t] === undefined) plan.single[t] = id;
      }
    }
    if (extraContacts.length) {
      plan.contacts = [...new Set([...(plan.contacts ?? []), ...extraContacts])];
    }
  }
  return plan;
}

export function planIsEmpty(plan: EntityLinkPlan): boolean {
  return Object.keys(plan.single).length === 0 && plan.contacts === undefined;
}

/** Throws if any referenced entity does not exist (never fabricates a link to nothing). */
export async function verifyEntitiesExist(sb: SupabaseClient, plan: EntityLinkPlan): Promise<void> {
  const checks: [string, string[]][] = [];
  for (const t of SINGLE_LINK_TYPES) {
    const v = plan.single[t];
    if (v) checks.push([t, [v]]);
  }
  if (plan.contacts?.length) checks.push(["contact", plan.contacts]);
  for (const [type, ids] of checks) {
    const { data, error } = await sb.from(TABLE_FOR[type]).select("id").in("id", ids);
    if (error) throw error;
    const found = new Set((data ?? []).map((r: { id: string }) => r.id));
    const missing = ids.filter((i) => !found.has(i));
    if (missing.length) throw new Error(`${type} not found: ${missing.join(", ")}`);
  }
}

/** Flatten a plan to task_links rows to ADD (used by task_create's p_links). */
export function planToLinks(plan: EntityLinkPlan): { link_type: string; link_id: string }[] {
  const out: { link_type: string; link_id: string }[] = [];
  for (const t of SINGLE_LINK_TYPES) {
    const v = plan.single[t];
    if (v) out.push({ link_type: t, link_id: v });
  }
  for (const c of plan.contacts ?? []) out.push({ link_type: "contact", link_id: c });
  return out;
}

/** Apply a plan to an existing task: replace-per-type semantics. Returns what changed. */
export async function applyEntityLinks(sb: SupabaseClient, taskId: string, plan: EntityLinkPlan) {
  const changed: Record<string, unknown> = {};
  const replaceType = async (type: string, ids: string[]) => {
    const { data: cur, error } = await sb.from("task_links").select("link_id").eq("task_id", taskId).eq("link_type", type);
    if (error) throw error;
    const before = (cur ?? []).map((r: { link_id: string }) => r.link_id);
    const stale = before.filter((i) => !ids.includes(i));
    if (stale.length) {
      const { error: delErr } = await sb.from("task_links").delete().eq("task_id", taskId).eq("link_type", type).in("link_id", stale);
      if (delErr) throw delErr;
    }
    const fresh = ids.filter((i) => !before.includes(i));
    if (fresh.length) {
      const { error: insErr } = await sb.from("task_links").insert(fresh.map((link_id) => ({ task_id: taskId, link_type: type, link_id })));
      if (insErr) throw insErr;
    }
    if (stale.length || fresh.length) changed[type] = { before, after: ids };
  };
  for (const t of SINGLE_LINK_TYPES) {
    const v = plan.single[t];
    if (v !== undefined) await replaceType(t, v ? [v] : []);
  }
  if (plan.contacts !== undefined) await replaceType("contact", plan.contacts);
  return changed;
}

/** Task ids carrying ALL the given links (AND across types) — backs task_list filters. */
export async function taskIdsWithLinks(
  sb: SupabaseClient,
  filters: { account_id?: string; deal_id?: string; contact_id?: string; campaign_id?: string },
): Promise<Set<string> | null> {
  const pairs: [string, string][] = [];
  if (filters.account_id) pairs.push(["account", filters.account_id]);
  if (filters.deal_id) pairs.push(["deal", filters.deal_id]);
  if (filters.contact_id) pairs.push(["contact", filters.contact_id]);
  if (filters.campaign_id) pairs.push(["campaign", filters.campaign_id]);
  if (!pairs.length) return null;
  let acc: Set<string> | null = null;
  for (const [type, id] of pairs) {
    const { data, error } = await sb.from("task_links").select("task_id").eq("link_type", type).eq("link_id", id.toLowerCase());
    if (error) throw error;
    const ids = new Set((data ?? []).map((r: { task_id: string }) => r.task_id));
    acc = acc ? new Set([...acc].filter((x) => ids.has(x))) : ids;
  }
  return acc;
}

export async function getEntityLinks(sb: SupabaseClient, taskId: string) {
  const { data, error } = await sb.from("task_links").select("link_type, link_id").eq("task_id", taskId).in("link_type", ["account", "contact", "deal", "campaign"]);
  if (error) throw error;
  const rows = (data ?? []) as { link_type: string; link_id: string }[];
  return {
    account_id: rows.find((r) => r.link_type === "account")?.link_id ?? null,
    deal_id: rows.find((r) => r.link_type === "deal")?.link_id ?? null,
    campaign_id: rows.find((r) => r.link_type === "campaign")?.link_id ?? null,
    contact_ids: rows.filter((r) => r.link_type === "contact").map((r) => r.link_id),
  };
}
