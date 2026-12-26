/**
 * MCP tools for the products catalog + deal line items + campaign_products join
 * (T#######, "Products: simple catalog table linked to deals (line items) +
 * campaigns"). See supabase/migrations/(earlier migration)
 * for the schema this is built on (products extension, deal_line_items capture,
 * campaign_products join, the `product_upsert` on_approve dispatcher kind, and
 * the `product_create`/`product_rename` human-only approval classes).
 *
 * SEVEN TOOLS:
 *   product_list · product_get · product_upsert ·
 *   deal_line_item_set · deal_line_items_list ·
 *   campaign_product_link · campaign_products_list
 *
 * NO new PAT scope is minted — these reuse products:read/products:write,
 * deals:read/deals:write, campaigns:read/campaigns:write (already catalogued
 * in public._pat_allowed_scopes()).
 *
 * Identity-class governance (the operator's never-auto-create house rule — (internal spec)
 * "Entity Resolution & Aliases"): product_upsert never writes a new product row
 * or renames an existing one directly. A create, or a rename of an existing
 * product's name/slug, is proposed as a pending `product_create`/`product_rename`
 * approval (mints via `on_approve: {kind:'product_upsert', ...}`, applied only
 * on the operator's approve-click in Cockpit — see `public.approval_human_only_classes`
 * and the patched `approvals_on_approve_dispatch_trg()`). Every other field on
 * an EXISTING product (status, price, description, ...) applies directly — it
 * is ordinary CRM detail, not an identity fact.
 *
 * These tools use `ctx.sb` (the caller's own PAT/OAuth-scoped client), not
 * `ctx.serviceSb` — products/deal_line_items/campaign_products RLS already
 * handles scoping via is_owner()/is_admin()/pat_has(), matching the existing
 * plain-CRM tools (campaign_list, campaign_members_list, deal_scorecard_set).
 * The approvals insert also goes through `ctx.sb` (same client
 * `approval_create` uses) — the `approvals_insert` RLS policy is
 * `WITH CHECK (true)` for any authenticated caller, so no extra scope is
 * needed for that one insert.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { containsPattern } from "./likeEscape.ts";

export type ProductToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type ProductToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: ProductToolCtx) => Promise<unknown>;
};

const PRODUCT_STATUSES = ["active", "retired"] as const;
const PRICING_MODELS = ["one-time", "recurring", "usage", "outcome-based"] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownerOf(ctx: ProductToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Dollars (as given by a caller) -> integer cents, same convention as
 * recordUpdateApply.ts's amount_cents write (Math.round(num * 100)). */
function centsFromDollars(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

/** Fetch one product row by id OR slug. Null if missing. No owner filter —
 * products RLS (is_owner()/is_admin()/pat_has) already scopes the read/write
 * through ctx.sb; this is a single-tenant catalog, same as campaign_list. */
async function findProduct(
  ctx: ProductToolCtx,
  idOrSlug: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await ctx.sb
    .from("products")
    .select(
      "id, name, slug, sku, description, product_line, status, list_price_cents, pricing_model, url, owner_user_id, team_id, created_at, updated_at",
    )
    .eq(isUuid(idOrSlug) ? "id" : "slug", idOrSlug)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

export const PRODUCT_TOOLS: Record<string, ProductToolDef> = {
  product_list: {
    scopes: ["products:read"],
    description:
      "List catalog products, newest-updated first. Filter by status (active|retired), product_line, or q (name search).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...PRODUCT_STATUSES] },
        product_line: { type: "string" },
        q: { type: "string", description: "Case-insensitive partial match on name" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const lim = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));
      let q = ctx.sb
        .from("products")
        .select(
          "id, name, slug, sku, description, product_line, status, list_price_cents, pricing_model, url, created_at, updated_at",
        )
        .order("updated_at", { ascending: false })
        .limit(lim);

      const status = str(ctx.args.status);
      if (status) {
        if (!PRODUCT_STATUSES.includes(status as typeof PRODUCT_STATUSES[number])) {
          return { ok: false, error: "invalid_arguments", message: `status must be one of ${PRODUCT_STATUSES.join(" | ")}` };
        }
        q = q.eq("status", status);
      }
      const productLine = str(ctx.args.product_line);
      if (productLine) q = q.eq("product_line", productLine);
      const search = str(ctx.args.q);
      if (search) q = q.ilike("name", containsPattern(search));

      const { data, error } = await q;
      if (error) throw error;
      return { ok: true, products: data ?? [], count: (data ?? []).length };
    },
  },

  product_get: {
    scopes: ["products:read"],
    description: "Fetch one product by id or slug.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "products.id (uuid) or slug" } },
      required: ["id"],
    },
    async run(ctx) {
      const key = str(ctx.args.id);
      if (!key) return { ok: false, error: "invalid_arguments", message: "id is required" };
      const product = await findProduct(ctx, key);
      if (!product) return { ok: false, error: "not_found", message: "no such product" };
      return { ok: true, product };
    },
  },

  product_upsert: {
    scopes: ["products:write"],
    description:
      "Create or update a catalog product. A CREATE (no id given, or id given but " +
      "unresolvable — return not_found instead of silently creating) or a RENAME " +
      "(id resolves AND a supplied name/slug differs from the current one) never " +
      "applies directly — it mints a pending product_create/product_rename approval " +
      "(on_approve kind product_upsert) that only the operator's approve-click in Cockpit " +
      "applies (identity-class fact, never-auto-create). Every other field on an " +
      "EXISTING product (description, product_line, status, list_price, " +
      "pricing_model, url) applies immediately. list_price is DOLLARS (converted " +
      "to list_price_cents).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing product id (uuid) or slug — omit to create." },
        name: { type: "string" },
        slug: { type: "string" },
        description: { type: "string" },
        product_line: { type: "string" },
        status: { type: "string", enum: [...PRODUCT_STATUSES] },
        list_price: { type: "number", description: "Dollars, e.g. 2500.00 -> list_price_cents 250000" },
        pricing_model: { type: "string", enum: [...PRICING_MODELS] },
        url: { type: "string" },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };

      const status = str(ctx.args.status);
      if (status && !PRODUCT_STATUSES.includes(status as typeof PRODUCT_STATUSES[number])) {
        return { ok: false, error: "invalid_arguments", message: `status must be one of ${PRODUCT_STATUSES.join(" | ")}` };
      }
      const pricingModel = str(ctx.args.pricing_model);
      if (pricingModel && !PRICING_MODELS.includes(pricingModel as typeof PRICING_MODELS[number])) {
        return { ok: false, error: "invalid_arguments", message: `pricing_model must be one of ${PRICING_MODELS.join(" | ")}` };
      }
      const listPriceCents = "list_price" in ctx.args ? centsFromDollars(ctx.args.list_price) : undefined;
      if ("list_price" in ctx.args && ctx.args.list_price != null && ctx.args.list_price !== "" && listPriceCents == null) {
        return { ok: false, error: "invalid_arguments", message: "list_price must be a number" };
      }

      const idKey = str(ctx.args.id);
      const suppliedName = str(ctx.args.name);
      const suppliedSlug = str(ctx.args.slug);
      const description = str(ctx.args.description);
      const productLine = str(ctx.args.product_line);
      const url = str(ctx.args.url);

      let existing: Record<string, unknown> | null = null;
      if (idKey) {
        existing = await findProduct(ctx, idKey);
        if (!existing) return { ok: false, error: "not_found", message: "no such product" };
      }

      // Build the fields object with ONLY the keys the caller actually supplied
      // (omit undefined — never send a value that would stomp a default/existing
      // value on the trigger's coalesce-based apply).
      const fields: Record<string, unknown> = {};
      if (suppliedName) fields.name = suppliedName;
      if (suppliedSlug) fields.slug = suppliedSlug;
      if (description) fields.description = description;
      if (productLine) fields.product_line = productLine;
      if (status) fields.status = status;
      if (listPriceCents != null) fields.list_price_cents = listPriceCents;
      if (pricingModel) fields.pricing_model = pricingModel;
      if (url) fields.url = url;

      if (!existing) {
        // CREATE — identity-class, always a pending approval.
        if (!suppliedName) {
          return { ok: false, error: "invalid_arguments", message: "name is required to create a product" };
        }
        // serviceSb (not ctx.sb): product_upsert's own declared scope is
        // products:write, not approvals:write, and approvals_insert RLS
        // requires pat_has('approvals:write') — mirroring icpTools.ts's
        // icp_propose_version (icp:write-scoped, serviceSb for its approval
        // insert), not approval_create's own sb usage (which is fine only
        // because approval_create itself is approvals:write-scoped).
        const { data: approval, error: apprErr } = await ctx.serviceSb
          .from("approvals")
          .insert({
            item_type: "product_create",
            item_id: crypto.randomUUID(),
            item_snapshot: fields,
            requested_by: "mcp:product_upsert",
            assigned_to: owner,
            owner_user_id: owner,
            status: "pending",
            title: `Create product: ${suppliedName}`,
            summary: `New catalog product proposed via MCP — applies on approval.`,
            on_approve: { kind: "product_upsert", fields },
          })
          .select("id")
          .single();
        if (apprErr) throw apprErr;
        return { ok: true, pended: true, approval_id: approval.id, item_type: "product_create" };
      }

      const nameChanged = suppliedName.length > 0 && suppliedName !== existing.name;
      const slugChanged = suppliedSlug.length > 0 && suppliedSlug !== existing.slug;

      if (nameChanged || slugChanged) {
        // RENAME — identity-class, always a pending approval.
        const newName = suppliedName || (existing.name as string);
        const { data: approval, error: apprErr } = await ctx.serviceSb
          .from("approvals")
          .insert({
            item_type: "product_rename",
            item_id: String(existing.id),
            item_snapshot: fields,
            requested_by: "mcp:product_upsert",
            assigned_to: owner,
            owner_user_id: owner,
            status: "pending",
            title: `Rename product: ${existing.name} -> ${newName}`,
            summary: `Product identity change proposed via MCP — applies on approval.`,
            on_approve: { kind: "product_upsert", id: existing.id, fields },
          })
          .select("id")
          .single();
        if (apprErr) throw apprErr;
        return { ok: true, pended: true, approval_id: approval.id, item_type: "product_rename" };
      }

      // PLAIN UPDATE — non-identity fields on an existing product apply directly.
      if (Object.keys(fields).length === 0) {
        return { ok: false, error: "invalid_arguments", message: "no fields supplied to update" };
      }
      const { data: updated, error: updErr } = await ctx.sb
        .from("products")
        .update(fields)
        .eq("id", existing.id)
        .select(
          "id, name, slug, sku, description, product_line, status, list_price_cents, pricing_model, url, updated_at",
        )
        .single();
      if (updErr) throw updErr;
      return { ok: true, applied: true, product: updated };
    },
  },

  deal_line_item_set: {
    scopes: ["deals:write"],
    description:
      "Create or update one line item on a deal. Not identity-class (unlike products) — " +
      "applies directly, scoped by deal_line_items RLS (the owning deal's owner). Pass id " +
      "to update an existing line item; omit it (with deal_id + name) to create one. " +
      "unit_amount is DOLLARS (converted to unit_amount_cents).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing deal_line_items.id — omit to create." },
        deal_id: { type: "string", description: "Required to create." },
        product_id: { type: "string" },
        name: { type: "string", description: "Required to create — the line's display name." },
        description: { type: "string" },
        quantity: { type: "number", default: 1 },
        unit_amount: { type: "number", description: "Dollars, e.g. 500.00 -> unit_amount_cents 50000" },
        sort_order: { type: "integer" },
      },
    },
    async run(ctx) {
      const id = str(ctx.args.id);
      const dealId = str(ctx.args.deal_id);
      const productId = str(ctx.args.product_id);
      const name = str(ctx.args.name);
      const description = str(ctx.args.description);

      const unitAmountCents = "unit_amount" in ctx.args ? centsFromDollars(ctx.args.unit_amount) : undefined;
      if ("unit_amount" in ctx.args && ctx.args.unit_amount != null && ctx.args.unit_amount !== "" && unitAmountCents == null) {
        return { ok: false, error: "invalid_arguments", message: "unit_amount must be a number" };
      }
      const quantity = ctx.args.quantity != null ? Number(ctx.args.quantity) : undefined;
      if (quantity != null && (!Number.isFinite(quantity) || quantity <= 0)) {
        return { ok: false, error: "invalid_arguments", message: "quantity must be a positive number" };
      }
      const sortOrder = ctx.args.sort_order != null ? Number(ctx.args.sort_order) : undefined;

      if (id) {
        const patch: Record<string, unknown> = {};
        if (productId) patch.product_id = productId;
        if (name) patch.name = name;
        if (description) patch.description = description;
        if (quantity != null) patch.quantity = quantity;
        if (unitAmountCents !== undefined) patch.unit_amount_cents = unitAmountCents;
        if (sortOrder != null) patch.sort_order = sortOrder;
        if (Object.keys(patch).length === 0) {
          return { ok: false, error: "invalid_arguments", message: "no fields supplied to update" };
        }
        const { data, error } = await ctx.sb
          .from("deal_line_items")
          .update(patch)
          .eq("id", id)
          .select("*")
          .single();
        if (error) throw error;
        return { ok: true, line_item: data };
      }

      if (!dealId || !name) {
        return { ok: false, error: "invalid_arguments", message: "deal_id and name are required to create a line item" };
      }
      const insertRow: Record<string, unknown> = { deal_id: dealId, name };
      if (productId) insertRow.product_id = productId;
      if (description) insertRow.description = description;
      if (quantity != null) insertRow.quantity = quantity;
      if (unitAmountCents != null) insertRow.unit_amount_cents = unitAmountCents;
      if (sortOrder != null) insertRow.sort_order = sortOrder;

      const { data, error } = await ctx.sb
        .from("deal_line_items")
        .insert(insertRow)
        .select("*")
        .single();
      if (error) throw error;
      return { ok: true, line_item: data };
    },
  },

  deal_line_items_list: {
    scopes: ["deals:read"],
    description: "List line items for a deal, with the linked product's name/slug, ordered by sort_order.",
    inputSchema: {
      type: "object",
      properties: { deal_id: { type: "string" } },
      required: ["deal_id"],
    },
    async run(ctx) {
      const dealId = str(ctx.args.deal_id);
      if (!dealId) return { ok: false, error: "invalid_arguments", message: "deal_id is required" };
      const { data, error } = await ctx.sb
        .from("deal_line_items")
        .select("*, products(name, slug)")
        .eq("deal_id", dealId)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return { ok: true, line_items: data ?? [], count: (data ?? []).length };
    },
  },

  campaign_product_link: {
    scopes: ["campaigns:write"],
    description:
      "Link (or unlink) a product to a campaign (campaign_products, many-to-many). " +
      "Linking twice is a no-op — returns already_linked:true rather than erroring.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string" },
        product_id: { type: "string" },
        unlink: { type: "boolean", default: false },
      },
      required: ["campaign_id", "product_id"],
    },
    async run(ctx) {
      const campaignId = str(ctx.args.campaign_id);
      const productId = str(ctx.args.product_id);
      if (!campaignId || !productId) {
        return { ok: false, error: "invalid_arguments", message: "campaign_id and product_id are required" };
      }

      if (ctx.args.unlink === true) {
        const { error } = await ctx.sb
          .from("campaign_products")
          .delete()
          .eq("campaign_id", campaignId)
          .eq("product_id", productId);
        if (error) throw error;
        return { ok: true, unlinked: true, campaign_id: campaignId, product_id: productId };
      }

      const { data, error } = await ctx.sb
        .from("campaign_products")
        .upsert(
          { campaign_id: campaignId, product_id: productId },
          { onConflict: "campaign_id,product_id", ignoreDuplicates: true },
        )
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return {
        ok: true,
        campaign_id: campaignId,
        product_id: productId,
        link_id: data?.id ?? null,
        already_linked: !data,
      };
    },
  },

  campaign_products_list: {
    scopes: ["campaigns:read"],
    description: "List products linked to a campaign, with each product's name/slug/status.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: { type: "string" } },
      required: ["campaign_id"],
    },
    async run(ctx) {
      const campaignId = str(ctx.args.campaign_id);
      if (!campaignId) return { ok: false, error: "invalid_arguments", message: "campaign_id is required" };
      const { data, error } = await ctx.sb
        .from("campaign_products")
        .select("id, created_at, products(id, name, slug, status, product_line)")
        .eq("campaign_id", campaignId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return { ok: true, products: data ?? [], count: (data ?? []).length };
    },
  },
};
