/**
 * MCP tool: marketing_media_publish (T#######).
 *
 * Gives Marketing Engine runtimes a sanctioned way to put an image/video into the
 * `marketing-media` bucket — the only bucket x-publisher / ig-publisher / tiktok-publisher
 * read (see _shared/xMedia.ts). Before this, a runtime could only upload to
 * `deliverables` (file_reserve -> PUT -> file_commit) and every image fix needed a human
 * handoff to move the bytes across.
 *
 * ONE TOOL: copy a COMMITTED `deliverables` file the caller owns into `marketing-media`,
 * optionally overwriting the destination (a v2 fix replaces the same path the scheduled
 * post already references).
 *
 * NO GENERAL SERVICE-KEY EXPOSURE. The caller never gets a storage credential or a
 * signed upload URL for marketing-media; the edge function performs the copy with its own
 * service client, so the blast radius is bounded by the guards below:
 *   - scope `marketing:media:write` — PAT-only, never in the OAuth floor
 *     (rules/mcp-tool-design.md: marketing:*:write stays PAT-only, always);
 *   - source must be a `ready` file owned by the PAT owner, image/* or video/mp4,
 *     size-capped, and its bytes re-hashed against files.sha256 before the write;
 *   - destination must sit under an allow-listed prefix, no traversal, extension must
 *     match the source mime;
 *   - overwrite reports the replaced object's size so the audit trail shows what changed.
 * Every call is audited centrally in mcp_audit_log (mcp/index.ts); the tool also returns
 * source file_id + sha256 so the git/run-log side can record the exact bytes published.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type MarketingMediaToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type MarketingMediaToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: MarketingMediaToolCtx) => Promise<unknown>;
};

export const MARKETING_MEDIA_BUCKET = "marketing-media";
const SOURCE_BUCKET = "deliverables";
/** Destination prefixes a runtime may write. Extend deliberately, not by caller input. */
export const MARKETING_MEDIA_PREFIXES = ["memes/", "images/", "video/"] as const;
const MAX_BYTES = 15 * 1024 * 1024;
const EXT_BY_MIME: Record<string, string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "video/mp4": ["mp4"],
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Returns a normalized destination key, or an error string. Pure — unit-testable. */
export function validateDestPath(raw: string, mime: string): { ok: true; path: string } | { ok: false; message: string } {
  const p = raw.trim();
  if (!p) return { ok: false, message: "dest_path is required" };
  if (p.startsWith("/") || p.includes("..") || p.includes("//") || p.includes("\\")) {
    return { ok: false, message: "dest_path must be a relative key with no '..', '//' or backslashes" };
  }
  if (!/^[a-z0-9][a-z0-9/_.-]*$/.test(p)) {
    return { ok: false, message: "dest_path may contain only lowercase a-z, 0-9, '/', '_', '.', '-'" };
  }
  if (!MARKETING_MEDIA_PREFIXES.some((pre) => p.startsWith(pre))) {
    return { ok: false, message: `dest_path must start with one of: ${MARKETING_MEDIA_PREFIXES.join(", ")}` };
  }
  const ext = p.slice(p.lastIndexOf(".") + 1);
  const allowed = EXT_BY_MIME[mime] ?? [];
  if (!allowed.includes(ext)) {
    return { ok: false, message: `dest_path extension must match source mime ${mime} (${allowed.join("|") || "unsupported"})` };
  }
  return { ok: true, path: p };
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function statDest(sb: SupabaseClient, key: string): Promise<{ found: boolean; size?: number }> {
  const idx = key.lastIndexOf("/");
  const { data, error } = await sb.storage
    .from(MARKETING_MEDIA_BUCKET)
    .list(key.slice(0, idx), { limit: 100, search: key.slice(idx + 1) });
  if (error) throw error;
  const hit = (data ?? []).find((o: { name: string }) => o.name === key.slice(idx + 1)) as
    | { metadata?: { size?: number } }
    | undefined;
  return hit ? { found: true, size: Number(hit.metadata?.size ?? NaN) } : { found: false };
}

export const MARKETING_MEDIA_TOOLS: Record<string, MarketingMediaToolDef> = {
  marketing_media_publish: {
    scopes: ["marketing:media:write"],
    description:
      "Copy a committed deliverables file you own into the marketing-media bucket (the bucket x-publisher/ig-publisher/tiktok-publisher read). Upload the image first via file_reserve -> PUT -> file_commit, then call this with the file_id and a dest_path like memes/2026-10-28-slug.png. overwrite defaults to true so a v2 fix replaces the path an already-scheduled post references; set overwrite=false to refuse if the object exists. Image/video only (png, jpg, gif, webp, mp4), <=15MB, destination under memes/ images/ or video/. Returns storage_path + media ref {storage_path, mime} for marketing_content_items.media_refs, and the size of any replaced object.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "files.id of a ready deliverables file you own" },
        dest_path: { type: "string", description: "Key inside marketing-media, e.g. memes/2026-10-28-approve-queue-c.png" },
        overwrite: { type: "boolean", default: true },
      },
      required: ["file_id", "dest_path"],
    },
    async run(ctx) {
      const owner = ctx.patOwnerUserId ?? ctx.authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      const overwrite = ctx.args.overwrite !== false;
      if (!fileId) return { ok: false, error: "invalid_arguments", message: "file_id is required" };

      const { data: row, error } = await ctx.serviceSb
        .from("files")
        .select("id, storage_path, mime_type, size_bytes, sha256, metadata")
        .eq("id", fileId)
        .eq("owner_user_id", owner)
        .maybeSingle();
      if (error) throw error;
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };
      if ((row.metadata as Record<string, unknown> | null)?.state !== "ready") {
        return { ok: false, error: "not_ready", message: "file is not committed — call file_commit first" };
      }
      const mime = String(row.mime_type ?? "").toLowerCase();
      if (!(mime in EXT_BY_MIME)) {
        return { ok: false, error: "unsupported_mime", message: `mime ${mime || "(none)"} is not publishable to marketing-media` };
      }
      if (Number(row.size_bytes) > MAX_BYTES) {
        return { ok: false, error: "too_large", message: `file exceeds ${MAX_BYTES} bytes` };
      }
      const dest = validateDestPath(str(ctx.args.dest_path), mime);
      if (!dest.ok) return { ok: false, error: "invalid_dest_path", message: dest.message };

      const prior = await statDest(ctx.serviceSb, dest.path);
      if (prior.found && !overwrite) {
        return { ok: false, error: "exists", dest_path: dest.path, message: "object exists and overwrite=false" };
      }

      const srcKey = String(row.storage_path).replace(/^\/+/, "").replace(new RegExp(`^${SOURCE_BUCKET}/`), "");
      const { data: blob, error: dlErr } = await ctx.serviceSb.storage.from(SOURCE_BUCKET).download(srcKey);
      if (dlErr || !blob) {
        return { ok: false, error: "object_missing", message: `source object not downloadable: ${dlErr?.message ?? "empty"}` };
      }
      const bytes = await blob.arrayBuffer();
      const actual = await sha256Hex(bytes);
      if (row.sha256 && String(row.sha256).toLowerCase() !== actual) {
        return { ok: false, error: "sha256_mismatch", message: "source bytes do not match files.sha256; nothing written" };
      }

      const { error: upErr } = await ctx.serviceSb.storage
        .from(MARKETING_MEDIA_BUCKET)
        .upload(dest.path, bytes, { contentType: mime, upsert: overwrite });
      if (upErr) return { ok: false, error: "upload_failed", message: upErr.message };

      return {
        ok: true,
        status: prior.found ? "overwritten" : "created",
        bucket: MARKETING_MEDIA_BUCKET,
        storage_path: dest.path,
        media_ref: { storage_path: dest.path, mime },
        source_file_id: fileId,
        sha256: actual,
        size_bytes: bytes.byteLength,
        replaced_size_bytes: prior.found ? prior.size ?? null : null,
      };
    },
  },
};
