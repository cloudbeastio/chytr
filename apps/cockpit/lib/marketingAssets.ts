/**
 * Session-JWT server helpers for the marketing assets library (T#######).
 *
 * A marketing asset is a versioned identity (deck, one-pager, logo, pack,
 * image, doc) layered on top of the EXISTING files scaffold — see
 * supabase/migrations/(earlier migration) and the
 * MCP equivalent in supabase/functions/mcp/marketingAssetTools.ts (same
 * shape, service-role side, for agent callers). Byte upload reuses the same
 * reserve → upload → commit contract as lib/filesAttach.ts (the operator is
 * is_owner(), so storage + files RLS already allow the path without
 * service_role) — this file does not re-implement hashing/versioning of the
 * underlying files row, only the asset-identity layer on top of it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";

type Sb = SupabaseClient;

const DELIVERABLES_BUCKET = "deliverables";

export const ASSET_KINDS = ["deck", "one-pager", "logo", "pack", "image", "doc", "other"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export type MarketingAsset = {
  id: string;
  slug: string;
  title: string;
  kind: string;
  domain: string | null;
  campaign_id: string | null;
  project_id: string | null;
  current_version_id: string | null;
  notes: string | null;
  brand_id: string | null;
  brand_slug: string | null;
  brand_name: string | null;
  created_at: string;
  updated_at: string;
};

export type Brand = {
  id: string;
  slug: string;
  name: string;
  domain: string | null;
  primary_color: string | null;
  accent_color: string | null;
  font: string | null;
};

/** Flatten the embedded `brands(slug, name)` join into brand_slug / brand_name. */
function withBrand(row: unknown): MarketingAsset {
  const r = row as Record<string, unknown> & { brands?: unknown };
  const raw = r.brands;
  const b = (Array.isArray(raw) ? raw[0] : raw) as { slug?: string; name?: string } | null | undefined;
  const { brands: _drop, ...rest } = r;
  return { ...rest, brand_slug: b?.slug ?? null, brand_name: b?.name ?? null } as MarketingAsset;
}

export async function listBrands(sb: Sb): Promise<Brand[]> {
  const { data, error } = await sb
    .from("brands")
    .select("id, slug, name, domain, primary_color, accent_color, font")
    .order("name", { ascending: true });
  if (error) throw new Error(errMsg(error, "brands list failed"));
  return (data ?? []) as Brand[];
}

/** Set (or clear, with null) an asset's brand by brand id. */
export async function setAssetBrand(
  sb: Sb,
  ownerUserId: string,
  assetId: string,
  brandId: string | null,
): Promise<MarketingAsset> {
  const { data, error } = await sb
    .from("marketing_assets")
    .update({ brand_id: brandId })
    .eq("id", assetId)
    .eq("owner_user_id", ownerUserId)
    .select("id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, brand_id, created_at, updated_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "brand update failed"));
  if (!data) throw new Error("no such marketing asset for this owner");
  return withBrand(data);
}

export type MarketingAssetVersion = {
  version_id: string;
  version: number;
  notes: string | null;
  created_at: string;
  file_id: string;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  confidentiality: string | null;
  domain: string | null;
};

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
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

function extOf(fileName: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return m ? m[1].toLowerCase() : "bin";
}

function objectKeyOf(storagePath: string): string {
  const p = storagePath.trim().replace(/^\/+/, "");
  return p.startsWith(`${DELIVERABLES_BUCKET}/`) ? p.slice(DELIVERABLES_BUCKET.length + 1) : p;
}

export async function listAssets(
  sb: Sb,
  ownerUserId: string,
  filters: { kind?: string; domain?: string; brandId?: string; campaignId?: string; projectId?: string } = {},
): Promise<MarketingAsset[]> {
  let q = sb
    .from("marketing_assets")
    .select("id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, brand_id, created_at, updated_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
    .eq("owner_user_id", ownerUserId)
    .order("updated_at", { ascending: false });
  if (filters.kind) q = q.eq("kind", filters.kind);
  if (filters.domain) q = q.eq("domain", filters.domain);
  if (filters.brandId) q = q.eq("brand_id", filters.brandId);
  if (filters.campaignId) q = q.eq("campaign_id", filters.campaignId);
  if (filters.projectId) q = q.eq("project_id", filters.projectId);
  const { data, error } = await q;
  if (error) throw new Error(errMsg(error, "marketing_assets list failed"));
  return (data ?? []).map(withBrand);
}

export async function getAsset(
  sb: Sb,
  ownerUserId: string,
  idOrSlug: string,
): Promise<{ asset: MarketingAsset; versions: MarketingAssetVersion[] } | null> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSlug);
  const { data: asset, error } = await sb
    .from("marketing_assets")
    .select("id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, brand_id, created_at, updated_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
    .eq("owner_user_id", ownerUserId)
    .eq(isUuid ? "id" : "slug", idOrSlug)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "marketing_assets get failed"));
  if (!asset) return null;

  const { data: versions, error: vErr } = await sb
    .from("marketing_asset_versions")
    .select(
      "id, version, notes, created_at, file_id, files!inner(file_name, mime_type, size_bytes, confidentiality, domain)",
    )
    .eq("asset_id", asset.id)
    .order("version", { ascending: false });
  if (vErr) throw new Error(errMsg(vErr, "marketing_asset_versions list failed"));

  const rows: MarketingAssetVersion[] = (versions ?? []).map((v) => {
    const fileRaw = (v as { files?: Record<string, unknown> | Record<string, unknown>[] }).files;
    const f = Array.isArray(fileRaw) ? fileRaw[0] : fileRaw;
    return {
      version_id: String((v as { id: string }).id),
      version: Number((v as { version: number }).version),
      notes: ((v as { notes?: string | null }).notes ?? null) as string | null,
      created_at: String((v as { created_at: string }).created_at),
      file_id: String((v as { file_id: string }).file_id),
      file_name: (f?.file_name as string | null) ?? null,
      mime_type: (f?.mime_type as string | null) ?? null,
      size_bytes: (f?.size_bytes as number | null) ?? null,
      confidentiality: (f?.confidentiality as string | null) ?? null,
      domain: (f?.domain as string | null) ?? null,
    };
  });

  return { asset: withBrand(asset), versions: rows };
}

export async function createAsset(
  sb: Sb,
  ownerUserId: string,
  input: {
    title: string;
    kind?: string;
    domain?: string | null;
    campaignId?: string | null;
    projectId?: string | null;
    notes?: string | null;
    brandId?: string | null;
  },
): Promise<MarketingAsset> {
  const title = input.title.trim();
  if (!title) throw new Error("title required");
  const kind = (input.kind || "other").trim();
  if (!ASSET_KINDS.includes(kind as AssetKind)) {
    throw new Error(`kind must be one of ${ASSET_KINDS.join(" | ")}`);
  }

  let slug = slugify(title);
  for (let attempt = 1; attempt <= 50; attempt++) {
    const candidate = attempt === 1 ? slug : `${slug}-${attempt}`;
    const { data: existing, error } = await sb
      .from("marketing_assets")
      .select("id")
      .eq("owner_user_id", ownerUserId)
      .eq("slug", candidate)
      .maybeSingle();
    if (error) throw new Error(errMsg(error, "slug lookup failed"));
    if (!existing) {
      slug = candidate;
      break;
    }
    if (attempt === 50) throw new Error("could not find a free slug after 50 attempts");
  }

  const { data, error } = await sb
    .from("marketing_assets")
    .insert({
      slug,
      title,
      kind,
      domain: input.domain || null,
      campaign_id: input.campaignId || null,
      project_id: input.projectId || null,
      notes: input.notes || null,
      brand_id: input.brandId || null,
      owner_user_id: ownerUserId,
      created_by: ownerUserId,
    })
    .select("id, slug, title, kind, domain, campaign_id, project_id, current_version_id, notes, brand_id, created_at, updated_at, brands:brands!marketing_assets_brand_id_fkey(slug, name)")
    .single();
  if (error) throw new Error(errMsg(error, "marketing_assets create failed"));
  return withBrand(data);
}

/**
 * Upload one new version's bytes and register it. Reuses the exact
 * reserve → upload → commit shape lib/filesAttach.ts uses for entity
 * attachments, scoped to family_slug = the asset's own slug so file_reserve's
 * per-family dedup/versioning on `files` lines up with the asset's version
 * history.
 */
export async function addAssetVersion(
  sb: Sb,
  ownerUserId: string,
  input: {
    assetId: string;
    bytes: Buffer;
    fileName: string;
    mimeType?: string | null;
    notes?: string | null;
    setCurrent?: boolean;
  },
): Promise<MarketingAssetVersion> {
  const { data: asset, error: assetErr } = await sb
    .from("marketing_assets")
    .select("id, slug, domain")
    .eq("owner_user_id", ownerUserId)
    .eq("id", input.assetId)
    .maybeSingle();
  if (assetErr) throw new Error(errMsg(assetErr, "asset lookup failed"));
  if (!asset) throw new Error("no such marketing asset for this owner");

  const fileName = input.fileName.trim();
  if (!fileName) throw new Error("file_name required");
  const sizeBytes = input.bytes.byteLength;
  if (sizeBytes <= 0) throw new Error("empty file");
  if (sizeBytes > 50 * 1024 * 1024) throw new Error("file too large (50MB max)");

  const domain = (asset.domain as string | null) || "shared";
  const familySlug = String(asset.slug);
  const sha = createHash("sha256").update(input.bytes).digest("hex");

  const { data: dupe, error: dupeErr } = await sb
    .from("files")
    .select("id, storage_path, version, mime_type, size_bytes, confidentiality, metadata")
    .eq("owner_user_id", ownerUserId)
    .eq("sha256", sha)
    .maybeSingle();
  if (dupeErr) throw new Error(errMsg(dupeErr, "dedup lookup failed"));

  let fileId: string;
  let mimeType: string | null = input.mimeType ?? null;
  const nowIso = new Date().toISOString();

  if (dupe) {
    fileId = dupe.id as string;
    mimeType = (dupe.mime_type as string | null) ?? mimeType;
    const meta = (dupe.metadata as Record<string, unknown> | null) ?? {};
    if ((meta.state ?? "ready") !== "ready") {
      const { error: upErr } = await sb.storage
        .from(DELIVERABLES_BUCKET)
        .upload(objectKeyOf(String(dupe.storage_path)), input.bytes, {
          contentType: mimeType || "application/octet-stream",
          upsert: true,
        });
      if (upErr) throw new Error(errMsg(upErr, "storage upload failed"));
      const { error: commitErr } = await sb
        .from("files")
        .update({ metadata: { ...meta, state: "ready", committed_at: nowIso } })
        .eq("id", fileId)
        .eq("owner_user_id", ownerUserId);
      if (commitErr) throw new Error(errMsg(commitErr, "file_commit failed"));
    }
  } else {
    const { data: last, error: lastErr } = await sb
      .from("files")
      .select("version")
      .eq("owner_user_id", ownerUserId)
      .eq("family_slug", familySlug)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastErr) throw new Error(errMsg(lastErr, "version lookup failed"));
    const fileVersion = Number(last?.version ?? 0) + 1;
    const storagePath = `${DELIVERABLES_BUCKET}/${domain}/${familySlug}/v${String(fileVersion).padStart(3, "0")}__${slugify(fileName)}.${extOf(fileName)}`;

    const { data: row, error: insErr } = await sb
      .from("files")
      .insert({
        owner_user_id: ownerUserId,
        storage_path: storagePath,
        file_name: fileName,
        mime_type: mimeType,
        size_bytes: sizeBytes,
        sha256: sha,
        version: fileVersion,
        family_slug: familySlug,
        domain,
        confidentiality: "internal",
        metadata: { state: "reserved", reserved_at: nowIso, source: "cockpit-marketing-assets" },
      })
      .select("id")
      .single();
    if (insErr) throw new Error(errMsg(insErr, "file_reserve failed"));
    if (!row?.id) throw new Error("file_reserve returned no id");
    fileId = row.id as string;

    const { error: upErr } = await sb.storage
      .from(DELIVERABLES_BUCKET)
      .upload(objectKeyOf(storagePath), input.bytes, {
        contentType: mimeType || "application/octet-stream",
        upsert: false,
      });
    if (upErr) throw new Error(errMsg(upErr, "storage upload failed"));

    const { error: commitErr } = await sb
      .from("files")
      .update({ metadata: { state: "ready", reserved_at: nowIso, committed_at: new Date().toISOString(), source: "cockpit-marketing-assets" } })
      .eq("id", fileId)
      .eq("owner_user_id", ownerUserId);
    if (commitErr) throw new Error(errMsg(commitErr, "file_commit failed"));
  }

  const { data: last, error: lastVerErr } = await sb
    .from("marketing_asset_versions")
    .select("version")
    .eq("asset_id", asset.id)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastVerErr) throw new Error(errMsg(lastVerErr, "version lookup failed"));
  const version = Number(last?.version ?? 0) + 1;

  const { data: versionRow, error: verErr } = await sb
    .from("marketing_asset_versions")
    .insert({
      asset_id: asset.id,
      version,
      file_id: fileId,
      notes: input.notes || null,
      owner_user_id: ownerUserId,
      created_by: ownerUserId,
    })
    .select("id, version, notes, created_at, file_id")
    .single();
  if (verErr) throw new Error(errMsg(verErr, "marketing_asset_versions insert failed"));

  if (input.setCurrent !== false) {
    const { error: updErr } = await sb
      .from("marketing_assets")
      .update({ current_version_id: versionRow.id })
      .eq("id", asset.id)
      .eq("owner_user_id", ownerUserId);
    if (updErr) throw new Error(errMsg(updErr, "current_version_id update failed"));
  }

  return {
    version_id: String(versionRow.id),
    version: Number(versionRow.version),
    notes: (versionRow.notes as string | null) ?? null,
    created_at: String(versionRow.created_at),
    file_id: fileId,
    file_name: fileName,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    confidentiality: dupe ? String(dupe.confidentiality ?? "internal") : "internal",
    domain,
  };
}

export async function setCurrentVersion(
  sb: Sb,
  ownerUserId: string,
  assetId: string,
  version: number,
): Promise<{ current_version_id: string; version: number }> {
  const { data: versionRow, error: verErr } = await sb
    .from("marketing_asset_versions")
    .select("id, version, asset_id")
    .eq("asset_id", assetId)
    .eq("version", version)
    .maybeSingle();
  if (verErr) throw new Error(errMsg(verErr, "version lookup failed"));
  if (!versionRow) throw new Error(`asset has no version ${version}`);

  const { error: updErr } = await sb
    .from("marketing_assets")
    .update({ current_version_id: versionRow.id })
    .eq("id", assetId)
    .eq("owner_user_id", ownerUserId);
  if (updErr) throw new Error(errMsg(updErr, "current_version_id update failed"));

  return { current_version_id: String(versionRow.id), version: Number(versionRow.version) };
}
