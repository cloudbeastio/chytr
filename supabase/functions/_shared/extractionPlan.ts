/**
 * Pure extraction-card planner. No npm/jsr imports so Node tests can load it.
 * Approve applies the card; reject applies nothing. SQL apply_extraction_action
 * is the production twin of simulateExtractionApply.
 */
import { sha256Hex } from "./hash.ts";

export type ExtractionItem = {
  id: string;
  action_type: string;
  confidence: number;
  evidence_excerpt?: string | null;
  payload: Record<string, unknown>;
};

export const CONTACT_FACT_FIELDS = [
  "title",
  "phone_primary",
  "linkedin_url",
  "lifecycle_stage",
  "seniority",
] as const;

export const ACCOUNT_FACT_FIELDS = [
  "industry",
  "employee_count_range",
  "annual_revenue_range",
  "headquarters_city",
  "headquarters_country",
  "website",
] as const;

const QUALITY_CLASSES = new Set([
  "substantive",
  "transactional",
  "notification",
  "digest",
  "noise",
]);

type ActivityLike = {
  type?: string | null;
  content?: string | null;
  raw_payload?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  extraction_result?: Record<string, unknown> | null;
};

function nonEmpty(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length ? t : null;
}

export function activityHasTranscript(activity: ActivityLike): boolean {
  const raw = activity.raw_payload ?? {};
  const meta = activity.metadata ?? {};
  if (nonEmpty(raw.transcript) || nonEmpty(raw.meeting_transcript) || nonEmpty(meta.transcript)) {
    return true;
  }
  const type = activity.type ?? "";
  if ((type === "meeting_note" || type === "meeting") && nonEmpty(activity.content)) {
    return true;
  }
  return false;
}

export function extractionItemKey(item: Pick<ExtractionItem, "id" | "action_type" | "payload">): string {
  if (item.id && item.id.trim()) return `${item.action_type}:${item.id.trim()}`;
  const p = item.payload ?? {};
  const bits = [
    item.action_type,
    p.email,
    p.name,
    p.predicate,
    p.field,
    p.value,
    p.description,
    p.entity_id,
    p.target_entity_id,
  ]
    .filter((v) => v != null && String(v).trim() !== "")
    .map((v) => String(v).trim());
  return bits.join("|") || item.action_type;
}

export function uuidFromSha256Hex(hex: string): string {
  const chars = hex.slice(0, 32).padEnd(32, "0").split("");
  chars[12] = "4";
  chars[16] = "a";
  const h = chars.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export async function extractionApprovalItemId(activityId: string, itemKey: string): Promise<string> {
  const hex = await sha256Hex(`${activityId}:${itemKey}`);
  return uuidFromSha256Hex(hex);
}

function asItem(raw: unknown): ExtractionItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const action = nonEmpty(row.action_type);
  if (!action) return null;
  const payload = row.payload && typeof row.payload === "object"
    ? row.payload as Record<string, unknown>
    : {};
  const id = nonEmpty(row.id) ?? extractionItemKey({ id: "", action_type: action, payload });
  const confidence = typeof row.confidence === "number" ? row.confidence : 0;
  return {
    id,
    action_type: action,
    confidence,
    evidence_excerpt: nonEmpty(row.evidence_excerpt),
    payload,
  };
}

function attendeesOf(raw: Record<string, unknown> | null | undefined): ExtractionItem[] {
  const list = raw?.attendees;
  if (!Array.isArray(list)) return [];
  const out: ExtractionItem[] = [];
  for (const entry of list) {
    let email: string | null = null;
    let name: string | null = null;
    if (typeof entry === "string") {
      email = nonEmpty(entry);
    } else if (entry && typeof entry === "object") {
      const o = entry as Record<string, unknown>;
      email = nonEmpty(o.email);
      name = nonEmpty(o.name) ?? nonEmpty(o.displayName);
    }
    if (!email) continue;
    out.push({
      id: `attendee:${email.toLowerCase()}`,
      action_type: "new_record",
      confidence: 0.5,
      payload: {
        proposed_type: "contact",
        name: name ?? email,
        email,
      },
    });
  }
  return out;
}

/** Stored extractions win. Attendees fill in only when nothing was stored. */
export function extractionsFromActivity(activity: ActivityLike): ExtractionItem[] {
  const result = activity.extraction_result ?? {};
  const llm = result.activity_llm;
  const storedRaw = llm && typeof llm === "object"
    ? (llm as Record<string, unknown>).extractions
    : result.extractions;
  if (Array.isArray(storedRaw) && storedRaw.length) {
    return storedRaw.map(asItem).filter((x): x is ExtractionItem => x != null);
  }
  if (!activityHasTranscript(activity)) return [];
  return attendeesOf(activity.raw_payload);
}

function uuidOf(v: unknown): string | null {
  const s = nonEmpty(v);
  if (!s) return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s)
    ? s
    : null;
}

function wantsHuman(payload: Record<string, unknown>): boolean {
  const flag = (v: unknown) => {
    const s = String(v ?? "").trim().toLowerCase();
    return s === "true" || s === "t" || s === "1";
  };
  return flag(payload.human_approval_to_close) || flag(payload.requires_human_review);
}

export function buildExtractionApproval(
  activityId: string,
  item: ExtractionItem,
): { on_approve: Record<string, unknown>; metadata: Record<string, unknown> } {
  const payload = item.payload ?? {};
  const metadata: Record<string, unknown> = {
    extraction_item_id: extractionItemKey(item),
    activity_id: activityId,
  };
  const apply = {
    kind: "extraction_apply",
    action_type: item.action_type,
    activity_id: activityId,
    extraction: item,
  };

  if (item.action_type === "merge") {
    const winner = uuidOf(payload.winner_id);
    const loser = uuidOf(payload.loser_id);
    const table = nonEmpty(payload.record_table) ?? nonEmpty(payload.table);
    if (winner && loser && table && winner !== loser) {
      metadata.merge_decision = { record_table: table, winner_id: winner, loser_id: loser };
      return { on_approve: { kind: "entity_merge" }, metadata };
    }
  }

  if (item.action_type === "action_item") {
    metadata.human_approval_to_close = wantsHuman(payload);
  }

  return { on_approve: apply, metadata };
}

export type SimEntity = {
  id: string;
  email?: string;
  full_name?: string;
  name?: string;
  title?: string;
  industry?: string;
  owner_user_id?: string;
};

export type SimStore = {
  contacts: SimEntity[];
  accounts: SimEntity[];
  mentions: Array<{ activity_id: string; entity_id: string; entity_type: string }>;
  tasks: Array<{
    id: string;
    title: string;
    human_approval_to_close: boolean;
    extraction_key: string;
  }>;
  deals: Array<{ id: string; name: string; owner_user_id: string }>;
  links: Array<{ activity_id: string; entity_id: string; link: string }>;
  activities: Array<{ id: string; quality_class?: string }>;
  merges: Array<{ winner_id: string; loser_id: string; record_table: string }>;
};

function cloneStore(store: SimStore): SimStore {
  return structuredClone(store);
}

let simSeq = 0;
function simId(prefix: string): string {
  simSeq += 1;
  return `${prefix}-${simSeq}`;
}

/**
 * In-memory twin of apply-on-approve. Reject returns the store unchanged.
 * A second approve of the same card does not insert a second row or rewrite an equal field.
 */
export function simulateExtractionApply(
  store: SimStore,
  approval: {
    status?: string;
    activity_id?: string;
    on_approve?: Record<string, unknown> | null;
    metadata?: Record<string, unknown> | null;
  },
  decision: "approved" | "rejected",
): SimStore {
  if (decision !== "approved") return store;
  const next = cloneStore(store);
  const action = approval.on_approve ?? {};
  const kind = String(action.kind ?? "");
  const activityId = String(action.activity_id ?? approval.activity_id ?? "");

  if (kind === "entity_merge") {
    const md = (approval.metadata?.merge_decision ?? {}) as Record<string, unknown>;
    const winner = String(md.winner_id ?? "");
    const loser = String(md.loser_id ?? "");
    const table = String(md.record_table ?? "");
    if (winner && loser && table && !next.merges.some((m) => m.winner_id === winner && m.loser_id === loser)) {
      next.merges.push({ winner_id: winner, loser_id: loser, record_table: table });
    }
    return next;
  }

  if (kind !== "extraction_apply") return next;
  const item = (action.extraction ?? {}) as ExtractionItem;
  const payload = item.payload ?? {};
  const actionType = String(action.action_type ?? item.action_type ?? "");

  if (actionType === "enrich_fact") {
    const target = String(payload.target_entity_id ?? payload.entity_id ?? "");
    const column = String(payload.predicate ?? payload.field ?? "");
    const value = payload.value == null ? "" : String(payload.value);
    const contact = next.contacts.find((c) => c.id === target);
    const account = next.accounts.find((a) => a.id === target);
    if (contact && (CONTACT_FACT_FIELDS as readonly string[]).includes(column)) {
      if (contact[column as "title"] !== value) contact[column as "title"] = value;
    } else if (account && (ACCOUNT_FACT_FIELDS as readonly string[]).includes(column)) {
      if ((account as Record<string, string>)[column] !== value) {
        (account as Record<string, string>)[column] = value;
      }
    }
    return next;
  }

  if (actionType === "new_mention" || actionType === "new_record") {
    const proposed = String(payload.proposed_type ?? "contact").toLowerCase();
    const entityType = proposed === "account" || proposed === "organization" ? "account" : "contact";
    let entityId = uuidOf(payload.entity_id) ?? uuidOf(payload.target_entity_id);
    if (!entityId) {
      const email = nonEmpty(payload.email)?.toLowerCase();
      const name = nonEmpty(payload.name);
      if (entityType === "contact") {
        const found = next.contacts.find((c) =>
          (email && c.email?.toLowerCase() === email) || (name && c.full_name?.toLowerCase() === name.toLowerCase())
        );
        if (found) entityId = found.id;
        else if (name || email) {
          entityId = simId("contact");
          next.contacts.push({
            id: entityId,
            email: email ?? undefined,
            full_name: name ?? email ?? undefined,
          });
        }
      } else if (name) {
        const found = next.accounts.find((a) => a.name?.toLowerCase() === name.toLowerCase());
        if (found) entityId = found.id;
        else {
          entityId = simId("account");
          next.accounts.push({ id: entityId, name });
        }
      }
    }
    if (entityId && !next.mentions.some((m) =>
      m.activity_id === activityId && m.entity_id === entityId && m.entity_type === entityType
    )) {
      next.mentions.push({ activity_id: activityId, entity_id: entityId, entity_type: entityType });
    }
    return next;
  }

  if (actionType === "link") {
    const entityId = String(payload.entity_id ?? "");
    const link = String(payload.link ?? "activity_contact");
    if (entityId && !next.links.some((l) =>
      l.activity_id === activityId && l.entity_id === entityId && l.link === link
    )) {
      next.links.push({ activity_id: activityId, entity_id: entityId, link });
    }
    return next;
  }

  if (actionType === "action_item") {
    const key = `${activityId}:${item.id ?? extractionItemKey(item)}`;
    if (!next.tasks.some((t) => t.extraction_key === key)) {
      const title = nonEmpty(payload.description) ?? nonEmpty(payload.name) ?? "Follow up";
      next.tasks.push({
        id: simId("task"),
        title,
        human_approval_to_close: wantsHuman(payload),
        extraction_key: key,
      });
    }
    return next;
  }

  if (actionType === "deal_proposal") {
    const name = nonEmpty(payload.name);
    const owner = String(payload.owner_user_id ?? "owner");
    if (name && !next.deals.some((d) => d.owner_user_id === owner && d.name.toLowerCase() === name.toLowerCase())) {
      next.deals.push({ id: simId("deal"), name, owner_user_id: owner });
    }
    return next;
  }

  if (actionType === "quality_refine") {
    const to = nonEmpty(payload.quality_class) ?? nonEmpty(payload.to);
    if (to && QUALITY_CLASSES.has(to)) {
      const row = next.activities.find((a) => a.id === activityId);
      if (row) {
        if (row.quality_class !== to) row.quality_class = to;
      } else {
        next.activities.push({ id: activityId, quality_class: to });
      }
    }
    return next;
  }

  return next;
}
