/**
 * Session-JWT server helpers for the products catalog surface (T#######,
 * Products flywheel gap #1) — see
 * supabase/migrations/(earlier migration).
 *
 * Three tables, one helper module:
 *  - `products`               — the catalog itself.
 *  - `deal_line_items`        — line items on a deal (product optional).
 *  - `campaign_products`      — many-to-many campaign <-> product join.
 *
 * Cockpit writes these DIRECTLY under the caller's session JWT (RLS-gated,
 * `is_owner()` — the operator's own session), NOT through `apply_field_write` /
 * `entity_create`. That provenance chokepoint is scoped to the six CRM
 * entity tables (`lib/api/entityWrite.ts` CRUD_TABLES) and products was never
 * added to it. The migration's draft-first governance (`product_create` /
 * `product_rename` landing in `approval_human_only_classes`) is specifically
 * for the MCP `product_upsert` tool (the AGENT path, service-role/PAT) —
 * the operator's own Cockpit session is already the trusted human path the whole
 * approvals system exists to gate agents in front of, so a create or rename
 * from this UI applies immediately, same as every other direct-insert board
 * (marketing assets, campaign members).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeLike } from "@/lib/mirrorListSearch";

type Sb = SupabaseClient;

export const PRODUCT_STATUSES = ["active", "retired"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const PRICING_MODELS = [
  "one-time",
  "recurring",
  "usage",
  "outcome-based",
] as const;
export type PricingModel = (typeof PRICING_MODELS)[number];

export type Product = {
  id: string;
  name: string;
  slug: string | null;
  sku: string | null;
  description: string | null;
  product_line: string | null;
  status: string;
  list_price_cents: number | null;
  pricing_model: string | null;
  url: string | null;
  created_at: string;
  updated_at: string;
};

export type DealLineItem = {
  id: string;
  deal_id: string;
  product_id: string | null;
  product_name: string | null;
  product_slug: string | null;
  name: string;
  description: string | null;
  quantity: number;
  unit_amount_cents: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type CampaignProductLink = {
  id: string;
  campaign_id: string;
  product_id: string;
  product_name: string | null;
  product_slug: string | null;
  product_status: string | null;
  created_at: string;
};

const PRODUCT_SELECT =
  "id, name, slug, sku, description, product_line, status, list_price_cents, pricing_model, url, created_at, updated_at";

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "product"
  );
}

/** Dollars (possibly a string like "1,500.00") -> integer cents, or null. */
export function dollarsToCents(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n =
    typeof raw === "number"
      ? raw
      : Number(String(raw).replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function centsToDollars(cents: number | null | undefined): number | null {
  if (cents == null) return null;
  return Math.round(cents) / 100;
}

async function uniqueSlug(
  sb: Sb,
  base: string,
  excludeId?: string,
): Promise<string> {
  const root = slugify(base);
  for (let attempt = 1; attempt <= 50; attempt++) {
    const candidate = attempt === 1 ? root : `${root}-${attempt}`;
    let q = sb.from("products").select("id").eq("slug", candidate);
    if (excludeId) q = q.neq("id", excludeId);
    const { data, error } = await q.maybeSingle();
    if (error) throw new Error(errMsg(error, "slug lookup failed"));
    if (!data) return candidate;
    if (attempt === 50) throw new Error("could not find a free slug after 50 attempts");
  }
  return root;
}

export async function listProducts(
  sb: Sb,
  filters: { status?: string; productLine?: string; q?: string; limit?: number } = {},
): Promise<Product[]> {
  let q = sb
    .from("products")
    .select(PRODUCT_SELECT)
    .order("updated_at", { ascending: false });
  if (filters.status) q = q.eq("status", filters.status);
  if (filters.productLine) q = q.eq("product_line", filters.productLine);
  if (filters.q) {
    const needle = safeLike(filters.q.trim()).trim();
    if (needle) q = q.or(`name.ilike.%${needle}%,slug.ilike.%${needle}%,sku.ilike.%${needle}%`);
  }
  q = q.limit(Math.min(Math.max(filters.limit || 500, 1), 2000));
  const { data, error } = await q;
  if (error) throw new Error(errMsg(error, "products list failed"));
  return (data ?? []) as Product[];
}

export async function getProduct(sb: Sb, idOrSlug: string): Promise<Product | null> {
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
  const { data, error } = await sb
    .from("products")
    .select(PRODUCT_SELECT)
    .eq(isUuid ? "id" : "slug", idOrSlug)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "product lookup failed"));
  return (data as Product | null) ?? null;
}

export async function createProduct(
  sb: Sb,
  ownerUserId: string,
  input: {
    name: string;
    slug?: string | null;
    description?: string | null;
    productLine?: string | null;
    status?: string | null;
    listPrice?: unknown;
    pricingModel?: string | null;
    url?: string | null;
  },
): Promise<Product> {
  const name = input.name.trim();
  if (!name) throw new Error("name required");
  const status = (input.status || "active").trim();
  if (!(PRODUCT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`status must be one of ${PRODUCT_STATUSES.join(" | ")}`);
  }
  if (
    input.pricingModel &&
    !(PRICING_MODELS as readonly string[]).includes(input.pricingModel)
  ) {
    throw new Error(`pricing_model must be one of ${PRICING_MODELS.join(" | ")}`);
  }
  const slug = await uniqueSlug(sb, input.slug?.trim() || name);

  const { data, error } = await sb
    .from("products")
    .insert({
      name,
      slug,
      description: input.description || null,
      product_line: input.productLine || null,
      status,
      list_price_cents: dollarsToCents(input.listPrice),
      pricing_model: input.pricingModel || null,
      url: input.url || null,
      owner_user_id: ownerUserId,
    })
    .select(PRODUCT_SELECT)
    .single();
  if (error) throw new Error(errMsg(error, "product create failed"));
  return data as Product;
}

/**
 * Update non-identity fields (status/description/product_line/list_price/
 * pricing_model/url). `name`/`slug` are accepted too — Cockpit's own session
 * is the trusted human path (see module header), so a rename here applies
 * directly rather than minting a card the way the MCP `product_upsert` tool
 * does. A rename re-derives a fresh unique slug from the new name unless an
 * explicit `slug` was also given.
 */
export async function updateProduct(
  sb: Sb,
  id: string,
  fields: {
    name?: string;
    slug?: string;
    description?: string | null;
    productLine?: string | null;
    status?: string;
    listPrice?: unknown;
    pricingModel?: string | null;
    url?: string | null;
  },
): Promise<Product> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (fields.status !== undefined) {
    if (!(PRODUCT_STATUSES as readonly string[]).includes(fields.status)) {
      throw new Error(`status must be one of ${PRODUCT_STATUSES.join(" | ")}`);
    }
    patch.status = fields.status;
  }
  if (fields.pricingModel !== undefined) {
    if (
      fields.pricingModel &&
      !(PRICING_MODELS as readonly string[]).includes(fields.pricingModel)
    ) {
      throw new Error(`pricing_model must be one of ${PRICING_MODELS.join(" | ")}`);
    }
    patch.pricing_model = fields.pricingModel || null;
  }
  if (fields.description !== undefined) patch.description = fields.description || null;
  if (fields.productLine !== undefined) patch.product_line = fields.productLine || null;
  if (fields.url !== undefined) patch.url = fields.url || null;
  if (fields.listPrice !== undefined) patch.list_price_cents = dollarsToCents(fields.listPrice);
  if (fields.name !== undefined && fields.name.trim()) {
    patch.name = fields.name.trim();
  }
  if (fields.slug !== undefined && fields.slug.trim()) {
    patch.slug = await uniqueSlug(sb, fields.slug, id);
  } else if (fields.name !== undefined && fields.name.trim()) {
    // Rename with no explicit slug: re-derive from the new name.
    patch.slug = await uniqueSlug(sb, fields.name, id);
  }

  const { data, error } = await sb
    .from("products")
    .update(patch)
    .eq("id", id)
    .select(PRODUCT_SELECT)
    .single();
  if (error) throw new Error(errMsg(error, "product update failed"));
  return data as Product;
}

// ---------------------------------------------------------------------------
// Deal line items
// ---------------------------------------------------------------------------

const LINE_ITEM_SELECT =
  "id, deal_id, product_id, name, description, quantity, unit_amount_cents, sort_order, created_at, updated_at, products(name, slug)";

function mapLineItem(row: Record<string, unknown>): DealLineItem {
  const productRaw = row.products as
    | { name?: string | null; slug?: string | null }
    | { name?: string | null; slug?: string | null }[]
    | null;
  const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
  return {
    id: String(row.id),
    deal_id: String(row.deal_id),
    product_id: (row.product_id as string | null) ?? null,
    product_name: product?.name ?? null,
    product_slug: product?.slug ?? null,
    name: String(row.name),
    description: (row.description as string | null) ?? null,
    quantity: Number(row.quantity ?? 1),
    unit_amount_cents: (row.unit_amount_cents as number | null) ?? null,
    sort_order: Number(row.sort_order ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function listDealLineItems(sb: Sb, dealId: string): Promise<DealLineItem[]> {
  const { data, error } = await sb
    .from("deal_line_items")
    .select(LINE_ITEM_SELECT)
    .eq("deal_id", dealId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new Error(errMsg(error, "deal_line_items list failed"));
  return (data ?? []).map((r) => mapLineItem(r as Record<string, unknown>));
}

export async function upsertDealLineItem(
  sb: Sb,
  input: {
    id?: string;
    dealId: string;
    productId?: string | null;
    name: string;
    description?: string | null;
    quantity?: number;
    unitAmount?: unknown;
    sortOrder?: number;
  },
): Promise<DealLineItem> {
  const name = input.name.trim();
  if (!name) throw new Error("name required");
  const quantity = input.quantity && input.quantity > 0 ? input.quantity : 1;
  const row: Record<string, unknown> = {
    deal_id: input.dealId,
    product_id: input.productId || null,
    name,
    description: input.description || null,
    quantity,
    unit_amount_cents: dollarsToCents(input.unitAmount),
    sort_order: input.sortOrder ?? 0,
  };
  if (input.id) {
    const { data, error } = await sb
      .from("deal_line_items")
      .update({ ...row, updated_at: new Date().toISOString() })
      .eq("id", input.id)
      .eq("deal_id", input.dealId)
      .select(LINE_ITEM_SELECT)
      .single();
    if (error) throw new Error(errMsg(error, "deal_line_items update failed"));
    return mapLineItem(data as Record<string, unknown>);
  }
  const { data, error } = await sb
    .from("deal_line_items")
    .insert(row)
    .select(LINE_ITEM_SELECT)
    .single();
  if (error) throw new Error(errMsg(error, "deal_line_items insert failed"));
  return mapLineItem(data as Record<string, unknown>);
}

export async function deleteDealLineItem(sb: Sb, dealId: string, id: string): Promise<void> {
  const { error } = await sb
    .from("deal_line_items")
    .delete()
    .eq("id", id)
    .eq("deal_id", dealId);
  if (error) throw new Error(errMsg(error, "deal_line_items delete failed"));
}

// ---------------------------------------------------------------------------
// Campaign <-> product links
// ---------------------------------------------------------------------------

const CAMPAIGN_PRODUCT_SELECT =
  "id, campaign_id, product_id, created_at, products(name, slug, status)";

function mapCampaignProduct(row: Record<string, unknown>): CampaignProductLink {
  const productRaw = row.products as
    | { name?: string | null; slug?: string | null; status?: string | null }
    | { name?: string | null; slug?: string | null; status?: string | null }[]
    | null;
  const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
  return {
    id: String(row.id),
    campaign_id: String(row.campaign_id),
    product_id: String(row.product_id),
    product_name: product?.name ?? null,
    product_slug: product?.slug ?? null,
    product_status: product?.status ?? null,
    created_at: String(row.created_at),
  };
}

export async function listCampaignProducts(
  sb: Sb,
  campaignId: string,
): Promise<CampaignProductLink[]> {
  const { data, error } = await sb
    .from("campaign_products")
    .select(CAMPAIGN_PRODUCT_SELECT)
    .eq("campaign_id", campaignId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(errMsg(error, "campaign_products list failed"));
  return (data ?? []).map((r) => mapCampaignProduct(r as Record<string, unknown>));
}

export async function linkCampaignProduct(
  sb: Sb,
  ownerUserId: string,
  campaignId: string,
  productId: string,
): Promise<{ linked: boolean; already_linked?: boolean }> {
  const { error } = await sb
    .from("campaign_products")
    .insert({ campaign_id: campaignId, product_id: productId, owner_user_id: ownerUserId });
  if (error) {
    if (error.code === "23505") return { linked: false, already_linked: true };
    throw new Error(errMsg(error, "campaign_products link failed"));
  }
  return { linked: true };
}

export async function unlinkCampaignProduct(
  sb: Sb,
  campaignId: string,
  productId: string,
): Promise<void> {
  const { error } = await sb
    .from("campaign_products")
    .delete()
    .eq("campaign_id", campaignId)
    .eq("product_id", productId);
  if (error) throw new Error(errMsg(error, "campaign_products unlink failed"));
}
