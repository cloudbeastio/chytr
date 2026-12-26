/**
 * Primary FK lookups on an entity row — the sold-to / campaign / deal /
 * party-role pointers that belong ON the record (not reverse related-list
 * membership). Used by EntityLookupPills so the drawer can open those
 * records with the existing stack back button.
 */

export type EntityLookup = {
  /** Entity table key for EntityDrawer.openEntity (accounts, campaigns, …). */
  table: string;
  id: string;
  /** Short role label shown as the chip etype (account, campaign, …). */
  label: string;
  name: string;
};

type LookupSpec = {
  idKey: string;
  nameKey: string;
  table: string;
  label: string;
};

/** Per-table FK specs, in display order. */
const LOOKUPS_BY_TABLE: Record<string, LookupSpec[]> = {
  contacts: [
    { idKey: "account_id", nameKey: "account_name", table: "accounts", label: "account" },
  ],
  deals: [
    {
      idKey: "account_id",
      nameKey: "account_name",
      table: "accounts",
      label: "account",
    },
    {
      idKey: "end_customer_account_id",
      nameKey: "end_customer_account_name",
      table: "accounts",
      label: "end customer",
    },
    {
      idKey: "bill_to_account_id",
      nameKey: "bill_to_account_name",
      table: "accounts",
      label: "bill-to",
    },
    {
      idKey: "referring_partner_account_id",
      nameKey: "referring_partner_account_name",
      table: "accounts",
      label: "partner",
    },
    {
      idKey: "campaign_id",
      nameKey: "campaign_name",
      table: "campaigns",
      label: "campaign",
    },
  ],
  projects: [
    {
      idKey: "account_id",
      nameKey: "account_name",
      table: "accounts",
      label: "account",
    },
    {
      idKey: "client_account_id",
      nameKey: "client_account_name",
      table: "accounts",
      label: "client",
    },
    {
      idKey: "end_customer_account_id",
      nameKey: "end_customer_account_name",
      table: "accounts",
      label: "end customer",
    },
    {
      idKey: "bill_to_account_id",
      nameKey: "bill_to_account_name",
      table: "accounts",
      label: "bill-to",
    },
    { idKey: "deal_id", nameKey: "deal_name", table: "deals", label: "deal" },
    {
      idKey: "campaign_id",
      nameKey: "campaign_name",
      table: "campaigns",
      label: "campaign",
    },
  ],
  territories: [
    {
      idKey: "partner_account_id",
      nameKey: "partner_account_name",
      table: "accounts",
      label: "partner",
    },
    {
      idKey: "parent_id",
      nameKey: "parent_name",
      table: "territories",
      label: "parent",
    },
  ],
};

/** Helper display keys that must not also render as plain field rows. */
export const LOOKUP_HELPER_FIELDS = new Set([
  "account_name",
  "account_slug",
  "campaign_name",
  "campaign_slug",
  "deal_name",
  "deal_slug",
  "client_account_name",
  "client_account_slug",
  "partner_account_name",
  "partner_account_slug",
  "end_customer_account_name",
  "end_customer_account_slug",
  "bill_to_account_name",
  "bill_to_account_slug",
  "referring_partner_account_name",
  "referring_partner_account_slug",
  "parent_name",
  "parent_slug",
]);

export function buildEntityLookups(
  recordTable: string,
  record: Record<string, unknown>,
): EntityLookup[] {
  const specs = LOOKUPS_BY_TABLE[recordTable];
  if (!specs?.length) return [];

  const out: EntityLookup[] = [];
  for (const spec of specs) {
    const id = record[spec.idKey];
    if (typeof id !== "string" || !id.trim()) continue;
    const rawName = record[spec.nameKey];
    const name =
      typeof rawName === "string" && rawName.trim() ? rawName.trim() : spec.label;
    out.push({
      table: spec.table,
      id: id.trim(),
      label: spec.label,
      name,
    });
  }
  return out;
}
