/**
 * Server-only helpers for the DB-direct Cockpit CRUD routes (W3-A).
 *
 * These routes write straight to cb-main through the provenance chokepoint
 * (`apply_field_write` / `entity_create`, supabase/migrations/20260728233000
 * + 20260728233500) under the caller's session JWT — never a PAT/service key.
 * Provenance src is ALWAYS 'human' from these routes (a the operator-in-Cockpit write).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EntityTable } from "@/lib/cbmainOps";

type Sb = SupabaseClient;

/** The six tables apply_field_write / entity_create allow-list (server-side,
 * see the migrations' `c_tables` constants). campaign_members / sdr_prospects
 * are read-only surfaces here — deliberately out of scope for W3-A. */
export const CRUD_TABLES: EntityTable[] = [
  "accounts",
  "contacts",
  "deals",
  "projects",
  "campaigns",
  "territories",
];

export function isCrudTable(table: string | null | undefined): table is EntityTable {
  return Boolean(table) && (CRUD_TABLES as string[]).includes(table as string);
}

/** FK column name -> the entity table it points at. Generic across all six
 * CRUD tables so PATCH/POST don't need per-table field metadata to resolve a
 * `{ slug }` shorthand into the real uuid. */
const FK_TARGET_TABLE: Record<string, EntityTable> = {
  account_id: "accounts",
  client_account_id: "accounts",
  partner_account_id: "accounts",
  // The party columns (party-roles Phase 1b, 20260809174600). Added 2026-08-09
  // so a caller can pass `{ slug: "umbrella-unlimited" }` for these exactly as
  // for every other account FK — without them a slug shorthand on a party
  // column raises "not a recognized FK column" rather than resolving.
  end_customer_account_id: "accounts",
  bill_to_account_id: "accounts",
  referring_partner_account_id: "accounts",
  deal_id: "deals",
  project_id: "projects",
  campaign_id: "campaigns",
  contact_id: "contacts",
  parent_id: "territories",
};

export class FieldResolveError extends Error {}

/**
 * Resolve one incoming field value to the shape apply_field_write / entity_create
 * expect. Every entity table carries a unique, immutable `slug` column post
 * Wave-1 ((earlier migration)) — so a caller may pass an FK
 * column as `{ slug: "acme-corp" }` instead of a raw uuid, and we look it up
 * directly against that column. Anything else passes through untouched (plain
 * text/number/boolean/array/null) — apply_field_write does its own type-cast
 * against the live catalog and raises loudly on a bad value.
 */
export async function resolveFieldValue(
  sb: Sb,
  field: string,
  raw: unknown,
): Promise<unknown> {
  const isSlugShorthand =
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).slug === "string";
  if (!isSlugShorthand) return raw;

  const targetTable = FK_TARGET_TABLE[field];
  if (!targetTable) {
    throw new FieldResolveError(
      `field ${field} does not support { slug } resolution (not a recognized FK column)`,
    );
  }
  const slug = String((raw as Record<string, unknown>).slug || "").trim();
  if (!slug) throw new FieldResolveError(`field ${field}: slug must be non-empty`);

  const { data, error } = await sb
    .from(targetTable)
    .select("id")
    .eq("slug", slug)
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new FieldResolveError(`field ${field}: slug lookup failed — ${error.message}`);
  }
  if (!data) {
    throw new FieldResolveError(`field ${field}: no ${targetTable} row with slug "${slug}"`);
  }
  return (data as { id: string }).id;
}

/**
 * Identity-class fields — never writable from this route (M0 governance,
 * 2026-08-11; migration (earlier migration)
 * added `aliases` + `canonical_contact_id` to apply_field_write's protected
 * list, joining `slug`/`id`).
 *
 * Short-circuited here rather than letting the RPC raise, so the drawer shows
 * the route forward instead of `column "aliases" on contacts is protected and
 * cannot be written through the chokepoint` — the design's §7.2c item 1
 * ("Cockpit must refuse identity-class fields with a message pointing at the
 * card, rather than surfacing apply_field_write's raw protected-column
 * exception"). Same rule for a human as for an agent: identity moves through a
 * card, and the card is the audit record.
 */
const IDENTITY_FIELD_GUIDANCE: Record<string, string> = {
  id: "a row id is never writable",
  slug: "a slug change is a rename — use the entity drawer's rename/merge card, not a field edit " +
    "(the slug is the wiki↔cb-main join key)",
  aliases: "aliases are identity — add one from the entity drawer, which mints an alias card; " +
    "the Contoso/Fabrikam cross-link is why this is not a free-text field",
  canonical_contact_id: "setting a canonical parent is a merge — use the entity drawer's merge flow, " +
    "which records winner/loser evidence",
};

export type FieldWriteResult = {
  field: string;
  applied: boolean;
  reason?: string | null;
  previous?: unknown;
  value?: unknown;
  error?: string;
};

/**
 * Resolve + apply one field via the provenance chokepoint. Never throws for a
 * per-field failure (protected column, bad cast, lower precedence) — every
 * outcome is captured in the returned result so the caller can report a
 * partial-success set instead of failing the whole PATCH on one bad field.
 */
export async function applyOneField(
  sb: Sb,
  table: EntityTable,
  id: string,
  actorId: string,
  field: string,
  rawValue: unknown,
): Promise<FieldWriteResult> {
  const identityGuidance = IDENTITY_FIELD_GUIDANCE[field];
  if (identityGuidance) {
    return {
      field,
      applied: false,
      reason: "identity_class",
      error: `${field} is an identity field and cannot be edited directly — ${identityGuidance}`,
    };
  }
  try {
    const value = await resolveFieldValue(sb, field, rawValue);
    const { data, error } = await sb.rpc("apply_field_write", {
      p_table: table,
      p_id: id,
      p_field: field,
      p_value: value === undefined ? null : value,
      p_src: "human",
      p_actor: actorId,
      p_confidence: null,
    });
    if (error) {
      // Duplicate-email conflict: name the contact that already holds the
      // email instead of surfacing the raw constraint name.
      if (
        table === "contacts" &&
        error.message.includes("contacts_owner_email_canonical_uk")
      ) {
        const email = String(rawValue ?? "").trim();
        if (email) {
          const { data: dupe } = await sb
            .from("contacts")
            .select("slug, full_name, email, title")
            .ilike("email", email)
            .limit(1)
            .maybeSingle();
          if (dupe) {
            return {
              field,
              applied: false,
              error:
                `email already on existing contact: ${dupe.full_name || dupe.slug} (${dupe.email})` +
                (dupe.title ? ` — ${dupe.title}` : ""),
            };
          }
        }
        return { field, applied: false, error: "email already on an existing contact" };
      }
      return { field, applied: false, error: error.message };
    }
    const row = (data ?? {}) as Record<string, unknown>;
    return {
      field,
      applied: Boolean(row.applied),
      reason: (row.reason as string) ?? null,
      previous: row.previous,
      value: row.value,
    };
  } catch (e) {
    return {
      field,
      applied: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Resolve every field in a create payload (fk `{ slug }` shorthand -> uuid),
 * collecting per-field resolution errors instead of throwing on the first one
 * so entity_create sees a fully-resolved object or the caller gets the full
 * list of what's wrong.
 */
export async function resolveCreateFields(
  sb: Sb,
  rawFields: Record<string, unknown>,
): Promise<{ fields: Record<string, unknown>; errors: Record<string, string> }> {
  const fields: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(rawFields)) {
    if (raw === undefined) continue;
    try {
      fields[key] = await resolveFieldValue(sb, key, raw);
    } catch (e) {
      errors[key] = e instanceof Error ? e.message : String(e);
    }
  }
  return { fields, errors };
}

/**
 * Archival ("soft delete") vocabulary per table — a status-ish column whose
 * CHECK constraint already carries a value that means "we're done with this
 * row" without asserting a false business outcome. Read directly off the live
 * migrations (not guessed):
 *  - accounts/contacts: `lifecycle_stage` CHECK includes 'cancelled'
 *    ("we initiated cut, will not do business again" —
 *    (earlier migration)). Used as the archive value.
 *  - projects: `status` CHECK includes 'cancelled'
 *    ((earlier migration)) — matches project.md's own
 *    `planning|active|paused|complete|cancelled` vocab.
 *  - campaigns: `status` CHECK literally includes 'archived'
 *    ((earlier migration)) — the obvious match.
 *  - territories: `status` has NO CHECK constraint (free text, default
 *    'active' — (earlier migration)); `(internal agent config)`
 *    documents `status: active | inactive`, so 'inactive' is used.
 *  - deals: deliberately OMITTED. `deals.status` CHECK is
 *    ('open','won','lost','stalled') only ((earlier migration))
 *    — every value asserts a real sales outcome; there is no neutral "archived"
 *    state. Writing 'lost' on delete would fabricate a business fact this repo's
 *    "never fabricate" rule forbids. DELETE on deals returns 501 instead of
 *    inventing an enum value.
 */
export const ARCHIVE_FIELD: Partial<
  Record<EntityTable, { field: string; value: string }>
> = {
  accounts: { field: "lifecycle_stage", value: "cancelled" },
  contacts: { field: "lifecycle_stage", value: "cancelled" },
  projects: { field: "status", value: "cancelled" },
  campaigns: { field: "status", value: "archived" },
  territories: { field: "status", value: "inactive" },
};
