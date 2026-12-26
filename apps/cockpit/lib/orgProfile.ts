import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Organization profile (New UI feedback, the operator 2026-12-17): the company's basic
 * info and a logo linked from the marketing-asset library, stored on the
 * tenant row (public.workspaces; migration 20261217232500). Session client
 * only: RLS lets owner/admin edit and members read their own workspace.
 */

type Sb = SupabaseClient;

export const ORG_TEXT_FIELDS = [
  "name",
  "legal_name",
  "website",
  "phone",
  "email",
  "address_line1",
  "address_line2",
  "city",
  "region",
  "postal_code",
  "country",
] as const;

export type OrgTextField = (typeof ORG_TEXT_FIELDS)[number];

export type OrgProfile = { id: string; logo_asset_id: string | null } & Record<
  OrgTextField,
  string | null
>;

const SELECT = ["id", ...ORG_TEXT_FIELDS, "logo_asset_id"].join(", ");
const MAX_FIELD = 300;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The signed-in user's workspace (single tenant today: the oldest row RLS
 * lets them see). Null when none is visible or the read fails. */
export async function readOrgProfile(sb: Sb): Promise<OrgProfile | null> {
  try {
    const { data, error } = await sb
      .from("workspaces")
      .select(SELECT)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as unknown as OrgProfile;
  } catch {
    return null;
  }
}

/**
 * Validate a PATCH body into a column patch. Text fields: trimmed, empty →
 * null, capped. `name` may not be blanked (the brand needs one).
 * logo_asset_id: a uuid or null. Unknown keys are ignored.
 */
export function orgPatchFrom(
  body: unknown,
): { ok: true; patch: Record<string, string | null> } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body required" };
  const src = body as Record<string, unknown>;
  const patch: Record<string, string | null> = {};
  for (const f of ORG_TEXT_FIELDS) {
    if (!(f in src)) continue;
    const v = src[f];
    if (v !== null && typeof v !== "string") return { ok: false, error: `${f} must be text` };
    const t = typeof v === "string" ? v.trim() : "";
    if (t.length > MAX_FIELD) return { ok: false, error: `${f} is too long` };
    if (f === "name" && !t) return { ok: false, error: "name is required" };
    patch[f] = t || null;
  }
  if ("logo_asset_id" in src) {
    const v = src.logo_asset_id;
    if (v === null || v === "") patch.logo_asset_id = null;
    else if (typeof v === "string" && UUID_RE.test(v)) patch.logo_asset_id = v;
    else return { ok: false, error: "logo_asset_id must be an asset id or null" };
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "nothing to update" };
  return { ok: true, patch };
}

/** The logo asset's current file, or null (no logo, no current version,
 * not readable by this user, or not an allowed raster image). */
export async function logoFileId(sb: Sb, assetId: string): Promise<string | null> {
  const { data: asset } = await sb
    .from("marketing_assets")
    .select("current_version_id")
    .eq("id", assetId)
    .maybeSingle();
  const versionId = (asset as { current_version_id?: string | null } | null)
    ?.current_version_id;
  if (!versionId) return null;
  const { data: version } = await sb
    .from("marketing_asset_versions")
    .select("file_id")
    .eq("id", versionId)
    .maybeSingle();
  const fileId = (version as { file_id?: string | null } | null)?.file_id ?? null;
  if (!fileId) return null;
  // Only raster images render as the logo; a PDF/SVG/deck picked by mistake
  // falls back to the text brand.
  const { data: file } = await sb
    .from("files")
    .select("mime_type")
    .eq("id", fileId)
    .maybeSingle();
  return isLogoMime((file as { mime_type?: string | null } | null)?.mime_type) ? fileId : null;
}

/** Logo uploads (Settings → Organization): raster images only, 2 MB max.
 * SVG is refused on purpose: it can carry script, and the logo is served
 * from a signed storage URL straight into an <img>/new tab. */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** Sniff the real image type from the first bytes; null when not a supported image. */
export function sniffImageMime(head: Uint8Array): string | null {
  const b = head;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return "image/webp";
  return null;
}

/** Validate a logo upload by size, declared type and sniffed bytes. The
 * sniffed type wins; a declared type that disagrees is refused. */
export function validateLogoUpload(input: {
  size: number;
  declaredMime: string | null | undefined;
  head: Uint8Array;
}): { ok: true; mime: string } | { ok: false; error: string } {
  if (!input.size || input.size <= 0) return { ok: false, error: "empty file" };
  if (input.size > LOGO_MAX_BYTES) return { ok: false, error: "logo too large (2 MB max)" };
  const sniffed = sniffImageMime(input.head);
  if (!sniffed) return { ok: false, error: "logo must be a PNG, JPEG, WebP or GIF image" };
  const declared = (input.declaredMime ?? "").toLowerCase().trim();
  if (declared && declared !== sniffed && !(declared === "image/jpg" && sniffed === "image/jpeg"))
    return { ok: false, error: "file type does not match its contents" };
  return { ok: true, mime: sniffed };
}

/** True when a stored file's mime type is an allowed logo image. */
export function isLogoMime(mime: string | null | undefined): boolean {
  return (LOGO_MIME_TYPES as readonly string[]).includes((mime ?? "").toLowerCase());
}
