/**
 * MCP tools for the marketing assets library (T#######).
 *
 * A "marketing asset" is a versioned identity (deck, one-pager, logo, pack,
 * ...) layered on top of the EXISTING public.files scaffold — see
 * supabase/migrations/(earlier migration) and
 * supabase/functions/mcp/fileTools.ts (§file_reserve/file_commit) for the
 * byte-storage half this reuses rather than duplicates.
 *
 * FIVE TOOLS:
 *   marketing_asset_create · marketing_asset_version_add ·
 *   marketing_asset_list · marketing_asset_get · marketing_asset_set_current
 *
 * NO new PAT scope is minted — these reuse files:read / files:write (already
 * catalogued in public._pat_allowed_scopes()), consistent with the RLS policies
 * the migration adds. A caller uploads bytes the normal way first
 * (file_reserve -> PUT -> file_commit, or the Cockpit session-JWT equivalent),
 * then calls marketing_asset_version_add with the resulting file_id — this
 * surface never touches Storage directly.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type MarketingAssetToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type MarketingAssetToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: MarketingAssetToolCtx) => Promise<unknown>;
};

const KINDS = ["deck", "one-pager", "logo", "pack", "image", "doc", "other"] as const;
const DOMAINS = ["ld", "cb", "shared"] as const;

function ownerOf(ctx: MarketingAssetToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "asset"
  );
}

type BrandRef = { slug: string; name: string } | null;

/** Flatten the embedded `brands(...)` join into brand_slug / brand_name. */
function withBrand<T extends Record<string, unknown>>(row: T) {
  const raw = (row as { brands?: unknown }).brands;
  const b = (Array.isArray(raw) ? raw[0] : raw) as BrandRef | undefined;
  const { brands: _drop, ...rest } = row as Record<string, unknown>;
  return { ...rest, brand_slug: b?.slug ?? null, brand_name: b?.name ?? null };
}

/** Resolve a brand slug to its id. Returns {error} for an unknown slug. */
async function resolveBrand(
  ctx: MarketingAssetToolCtx,
  slug: string,
): Promise<{ id: string } | { error: string }> {
  const { data, error } = await ctx.serviceSb.from("brands").select("id").eq("slug", slug.toLowerCase()).maybeSingle();
  if (error) throw error;
  if (!data) return { error: `unknown brand slug '${slug}'` };
  return { id: String(data.id) };
}

/** Fetch an asset row this owner can see, by id OR slug. Null if missing. */
async function findAsset(
  ctx: MarketingAssetToolCtx,
  owner: string,
  idOrSlug: string,
): Promise<Record<string, unknown> | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
  const { data, error } = await ctx.serviceSb
    .from("marketing_assets")
    .select(
      "id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, owner_user_id, created_by, created_at, updated_at, metadata, brand_id, brands:brands!marketing_assets_brand_id_fkey(slug, name)",
    )
    .eq("owner_user_id", owner)
    .eq(isUuid ? "id" : "slug", idOrSlug)
    .maybeSingle();
  if (error) throw error;
  return data ? withBrand(data as Record<string, unknown>) : null;
}

/** A `files` row this owner holds, and 'ready' (committed) — never a bare 'reserved' row. */
async function readyOwnedFile(ctx: MarketingAssetToolCtx, fileId: string, owner: string) {
  const { data, error } = await ctx.serviceSb
    .from("files")
    .select("id, owner_user_id, file_name, mime_type, size_bytes, version, family_slug, domain, confidentiality, metadata")
    .eq("id", fileId)
    .eq("owner_user_id", owner)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const meta = (data.metadata as Record<string, unknown> | null) ?? {};
  if ((meta.state ?? "ready") !== "ready") return null;
  return data;
}

async function versionsForAsset(ctx: MarketingAssetToolCtx, assetId: string) {
  const { data, error } = await ctx.serviceSb
    .from("marketing_asset_versions")
    .select(
      "id, version, file_id, notes, created_by, created_at, files!inner(id, file_name, mime_type, size_bytes, storage_path, confidentiality, domain)",
    )
    .eq("asset_id", assetId)
    .order("version", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((v: Record<string, unknown>) => {
    const f = (Array.isArray(v.files) ? v.files[0] : v.files) as Record<string, unknown> | undefined;
    return {
      version_id: v.id,
      version: v.version,
      notes: v.notes,
      created_by: v.created_by,
      created_at: v.created_at,
      file_id: v.file_id,
      file_name: f?.file_name ?? null,
      mime_type: f?.mime_type ?? null,
      size_bytes: f?.size_bytes ?? null,
      confidentiality: f?.confidentiality ?? null,
      domain: f?.domain ?? null,
    };
  });
}

export const MARKETING_ASSET_TOOLS: Record<string, MarketingAssetToolDef> = {
  marketing_asset_create: {
    scopes: ["files:write"],
    description:
      "Create a marketing-asset IDENTITY (deck, one-pager, logo, pack, image, doc). Byte-free — call marketing_asset_version_add afterward with a file_id already reserved/committed via file_reserve+file_commit. slug is derived from title when omitted and must be unique per owner; a collision gets -2, -3, ... appended.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        slug: { type: "string", description: "Stable key; also used as the files.family_slug for every version. Derived from title if omitted." },
        kind: { type: "string", enum: [...KINDS], default: "other" },
        domain: { type: "string", enum: [...DOMAINS] },
        campaign_id: { type: "string" },
        project_id: { type: "string" },
        notes: { type: "string" },
        brand: { type: "string", description: "brands.slug (e.g. 'chytr', 'chytr'). Unknown slug is an error." },
        metadata: { type: "object", description: "Free-form jsonb stored on the asset." },
      },
      required: ["title"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const title = str(ctx.args.title);
      if (!title) return { ok: false, error: "invalid_arguments", message: "title is required" };
      const kind = str(ctx.args.kind) || "other";
      if (!KINDS.includes(kind as typeof KINDS[number])) {
        return { ok: false, error: "invalid_arguments", message: `kind must be one of ${KINDS.join(" | ")}` };
      }
      const domain = str(ctx.args.domain).toLowerCase() || null;
      if (domain && !DOMAINS.includes(domain as typeof DOMAINS[number])) {
        return { ok: false, error: "invalid_arguments", message: `domain must be one of ${DOMAINS.join(" | ")}` };
      }
      const campaignId = str(ctx.args.campaign_id) || null;
      const projectId = str(ctx.args.project_id) || null;

      let brandId: string | null = null;
      const brandSlug = str(ctx.args.brand);
      if (brandSlug) {
        const r = await resolveBrand(ctx, brandSlug);
        if ("error" in r) return { ok: false, error: "unknown_brand", message: r.error };
        brandId = r.id;
      }
      const metaArg = ctx.args.metadata;
      if (metaArg !== undefined && (typeof metaArg !== "object" || metaArg === null || Array.isArray(metaArg))) {
        return { ok: false, error: "invalid_arguments", message: "metadata must be a JSON object" };
      }

      let slug = slugify(str(ctx.args.slug) || title);
      // Collision handling: -2, -3, ... appended per owner (mirrors file_reserve's
      // per-family version auto-increment in spirit, applied to the slug instead).
      for (let attempt = 1; attempt <= 50; attempt++) {
        const candidate = attempt === 1 ? slug : `${slug}-${attempt}`;
        const { data: existing, error: existErr } = await ctx.serviceSb
          .from("marketing_assets")
          .select("id")
          .eq("owner_user_id", owner)
          .eq("slug", candidate)
          .maybeSingle();
        if (existErr) throw existErr;
        if (!existing) {
          slug = candidate;
          break;
        }
        if (attempt === 50) {
          return { ok: false, error: "slug_exhausted", message: "could not find a free slug after 50 attempts" };
        }
      }

      const { data: row, error: insErr } = await ctx.serviceSb
        .from("marketing_assets")
        .insert({
          slug,
          title,
          kind,
          domain,
          campaign_id: campaignId,
          project_id: projectId,
          notes: str(ctx.args.notes) || null,
          brand_id: brandId,
          ...(metaArg ? { metadata: metaArg } : {}),
          owner_user_id: owner,
          created_by: ctx.authUserId ?? owner,
        })
        .select("id, slug, title, kind, domain, campaign_id, project_id, metadata, brand_id, created_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
        .single();
      if (insErr) throw insErr;

      return { ok: true, asset: withBrand(row as Record<string, unknown>), next: "call marketing_asset_version_add(asset_id, file_id) with a file_id already reserved+committed under family_slug='" + slug + "'." };
    },
  },

  marketing_asset_version_add: {
    scopes: ["files:write"],
    description:
      "Add one immutable version to an existing asset, pointing at a file_id you already reserved+committed (file_reserve -> PUT -> file_commit) — this tool never touches Storage. version auto-increments per asset unless given explicitly. Sets marketing_assets.current_version_id to the new version unless set_current=false (e.g. uploading an alternate cut you don't want to promote yet).",
    inputSchema: {
      type: "object",
      properties: {
        asset_id: { type: "string", description: "marketing_assets.id or slug" },
        file_id: { type: "string" },
        version: { type: "integer", minimum: 1, description: "Omit to auto-increment" },
        notes: { type: "string" },
        set_current: { type: "boolean", default: true },
      },
      required: ["asset_id", "file_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const assetKey = str(ctx.args.asset_id);
      const fileId = str(ctx.args.file_id);
      if (!assetKey || !fileId) {
        return { ok: false, error: "invalid_arguments", message: "asset_id and file_id are required" };
      }

      const asset = await findAsset(ctx, owner, assetKey);
      if (!asset) return { ok: false, error: "not_found", message: "no such marketing asset for this owner" };

      const file = await readyOwnedFile(ctx, fileId, owner);
      if (!file) {
        return {
          ok: false,
          error: "file_not_ready",
          message: "file_id does not resolve to a 'ready' (committed) file you own — call file_commit first.",
        };
      }

      let version = Number(ctx.args.version ?? 0);
      if (!Number.isFinite(version) || version < 1) {
        const { data: last, error: lastErr } = await ctx.serviceSb
          .from("marketing_asset_versions")
          .select("version")
          .eq("asset_id", asset.id)
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (lastErr) throw lastErr;
        version = Number(last?.version ?? 0) + 1;
      }

      const { data: versionRow, error: insErr } = await ctx.serviceSb
        .from("marketing_asset_versions")
        .insert({
          asset_id: asset.id,
          version,
          file_id: fileId,
          notes: str(ctx.args.notes) || null,
          owner_user_id: owner,
          created_by: ctx.authUserId ?? owner,
        })
        .select("id, version, file_id, created_at")
        .single();
      if (insErr) throw insErr;

      const setCurrent = ctx.args.set_current !== false;
      if (setCurrent) {
        const { error: updErr } = await ctx.serviceSb
          .from("marketing_assets")
          .update({ current_version_id: versionRow.id })
          .eq("id", asset.id)
          .eq("owner_user_id", owner);
        if (updErr) throw updErr;
      }

      return {
        ok: true,
        asset_id: asset.id,
        version: versionRow,
        is_current: setCurrent,
        file_name: file.file_name,
      };
    },
  },

  marketing_asset_list: {
    scopes: ["files:read"],
    description: "List marketing assets, newest-updated first. Filter by kind, domain, brand (slug), campaign_id, or project_id. Rows include brand_slug/brand_name and metadata.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...KINDS] },
        domain: { type: "string", enum: [...DOMAINS] },
        brand: { type: "string", description: "brands.slug filter" },
        campaign_id: { type: "string" },
        project_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));

      let q = ctx.serviceSb
        .from("marketing_assets")
        .select("id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, metadata, brand_id, created_at, updated_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
        .eq("owner_user_id", owner)
        .order("updated_at", { ascending: false })
        .limit(limit);

      const kind = str(ctx.args.kind);
      if (kind) q = q.eq("kind", kind);
      const domain = str(ctx.args.domain).toLowerCase();
      if (domain) q = q.eq("domain", domain);
      const brandSlug = str(ctx.args.brand);
      if (brandSlug) {
        const r = await resolveBrand(ctx, brandSlug);
        if ("error" in r) return { ok: false, error: "unknown_brand", message: r.error };
        q = q.eq("brand_id", r.id);
      }
      const campaignId = str(ctx.args.campaign_id);
      if (campaignId) q = q.eq("campaign_id", campaignId);
      const projectId = str(ctx.args.project_id);
      if (projectId) q = q.eq("project_id", projectId);

      const { data, error } = await q;
      if (error) throw error;
      const assets = (data ?? []).map((r) => withBrand(r as Record<string, unknown>));
      return { ok: true, assets, count: assets.length };
    },
  },

  marketing_asset_get: {
    scopes: ["files:read"],
    description: "One asset's identity plus its full version history (newest first) and which version is current.",
    inputSchema: {
      type: "object",
      properties: { asset_id: { type: "string", description: "marketing_assets.id or slug" } },
      required: ["asset_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const assetKey = str(ctx.args.asset_id);
      if (!assetKey) return { ok: false, error: "invalid_arguments", message: "asset_id is required" };

      const asset = await findAsset(ctx, owner, assetKey);
      if (!asset) return { ok: false, error: "not_found", message: "no such marketing asset for this owner" };

      const versions = await versionsForAsset(ctx, String(asset.id));
      return { ok: true, asset, versions, count: versions.length };
    },
  },

  marketing_asset_set_current: {
    scopes: ["files:write"],
    description:
      "Point marketing_assets.current_version_id at a DIFFERENT existing version of this asset (rollback to an earlier version, or promote a version uploaded with set_current=false). Never deletes or mutates any version row — versions are immutable.",
    inputSchema: {
      type: "object",
      properties: {
        asset_id: { type: "string", description: "marketing_assets.id or slug" },
        version: { type: "integer", minimum: 1 },
      },
      required: ["asset_id", "version"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const assetKey = str(ctx.args.asset_id);
      const version = Number(ctx.args.version ?? 0);
      if (!assetKey || !Number.isFinite(version) || version < 1) {
        return { ok: false, error: "invalid_arguments", message: "asset_id and a positive integer version are required" };
      }

      const asset = await findAsset(ctx, owner, assetKey);
      if (!asset) return { ok: false, error: "not_found", message: "no such marketing asset for this owner" };

      const { data: versionRow, error: verErr } = await ctx.serviceSb
        .from("marketing_asset_versions")
        .select("id, version")
        .eq("asset_id", asset.id)
        .eq("version", version)
        .maybeSingle();
      if (verErr) throw verErr;
      if (!versionRow) {
        return { ok: false, error: "not_found", message: `asset has no version ${version}` };
      }

      const { error: updErr } = await ctx.serviceSb
        .from("marketing_assets")
        .update({ current_version_id: versionRow.id })
        .eq("id", asset.id)
        .eq("owner_user_id", owner);
      if (updErr) throw updErr;

      return { ok: true, asset_id: asset.id, current_version_id: versionRow.id, current_version: versionRow.version };
    },
  },
};
