/**
 * MCP tools for the files / deliverables access surface (Phase 2).
 *
 * Spec: (internal design doc)
 *       §10.1 (the three-step reserve/upload/commit contract), §10.3 (signed
 *       upload URL; base64-through-an-edge-function is deliberately NOT built),
 *       §10.5 (the final tool table), §5 (scopes + OAuth posture), §12 (guardrails).
 *
 * Wired into TOOLS via spread in index.ts — this file is the SoT for these tools.
 *
 * SEVEN TOOLS, no more and no fewer:
 *   file_reserve · file_commit · file_link · file_unlink · file_share_record
 *   files_for_entity · file_signed_url
 *
 * THERE IS NO `file_delete`, AND NONE MAY BE ADDED (§12). Deleting a `files`
 * row cascades to its links AND its share history — the ledger of what a
 * customer actually holds. Deletion stays a human action outside this surface.
 *
 * NOTHING HERE TRANSMITS A FILE TO ANYONE. `file_share_record` is a LEDGER
 * write recording a share that ALREADY happened; it sends nothing. Draft-and-hold
 * (operator/preferences.md) is untouched, and the marketing auto-publish carve-out
 * explicitly does not extend to relationship-facing deliverables.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type FileToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type FileToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: FileToolCtx) => Promise<unknown>;
};

/** The single private bucket (design D2 — not split LD/CB, not public). */
export const DELIVERABLES_BUCKET = "deliverables";

/**
 * `files.storage_path` is stored BUCKET-QUALIFIED (`deliverables/<domain>/…`)
 * because that is the path convention §1 states and the shape the operator will see when
 * he browses Storage. The Storage API addresses objects by key WITHIN the
 * bucket, so every storage call strips the prefix through this one function —
 * never inline, so the two can never drift apart.
 */
export function objectKeyOf(storagePath: string): string {
  const p = storagePath.trim().replace(/^\/+/, "");
  return p.startsWith(`${DELIVERABLES_BUCKET}/`) ? p.slice(DELIVERABLES_BUCKET.length + 1) : p;
}

/**
 * Signed-URL TTL is CONFIG, keyed off the file's confidentiality label — NEVER
 * a constant in the handler (task requirement D; design §11 couples it to the
 * Gmail path).
 *
 * D-the operator-2 RESOLVED (the operator, 2026-08-06): the design's recommended values are
 * ACCEPTED — 7 days for customer-shareable / partner-shareable, 1 hour for
 * internal. They are seeded into `app_settings.files.signed_url_ttl_seconds` by
 * migration (earlier migration), and `file_signed_url` reads
 * that row per call, so they stay retunable with one UPDATE — no redeploy, no
 * code change. The map below is used ONLY when the config row is missing or
 * unparseable: a config read must never hard-fail a download.
 */
export const SIGNED_URL_TTL_CONFIG_KEY = "files.signed_url_ttl_seconds";
export const SIGNED_URL_TTL_FALLBACK_SECONDS: Record<string, number> = {
  "internal": 3600,
  "partner-shareable": 604800,
  "customer-shareable": 604800,
};

/**
 * Supabase `createSignedUploadUrl` TTL is fixed at 2 hours by the platform and
 * takes no expiry argument (verified against the Supabase JS reference,
 * 2026-08-06). The design asked for 30 minutes (§10.3); that number is NOT
 * reachable through this API, so the tool reports the REAL expiry rather than
 * asserting the spec's.
 *
 * ACCEPTED (the operator, 2026-08-06): "2 hours is fine." The §10.3 figure stands
 * corrected at 2h — do not reintroduce a 30-minute claim. The abandoned-upload
 * cleanup the shorter window was protecting is delivered anyway by S5, the
 * reserved-row reaper, which reaps any `reserved` row older than 1 hour
 * (Phase 4).
 */
export const SIGNED_UPLOAD_URL_TTL_SECONDS = 2 * 60 * 60;

const CONFIDENTIALITY = ["internal", "partner-shareable", "customer-shareable"] as const;
const LINK_KINDS = ["output-of", "attached-to"] as const;
/** SINGULAR literals — matches the file_links CHECK. Never "normalize" to plural (§ literal discipline). */
const ENTITY_TYPES = ["campaign", "account", "contact", "deal", "product", "project", "activity", "task"] as const;
const SHARED_VIA = ["gmail", "email", "slack", "sharepoint", "drive", "link", "in-person", "other"] as const;

function ownerOf(ctx: FileToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "file";
}

function extOf(fileName: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return m ? m[1].toLowerCase() : "bin";
}

/**
 * The confidentiality gate (D-the operator-1). `file_share_record` refuses to log a share
 * whose audience the label forbids.
 *
 * THE RULE, and it is deliberately coarse: a share row always targets a contact
 * or an account — i.e. a party outside this system — so an `internal` file
 * cannot legitimately carry one, and the gate refuses. `partner-shareable` and
 * `customer-shareable` both pass.
 *
 * RESOLVED (the operator, 2026-08-06): "just leave for internal for now." The gate stays
 * internal-only. Distinguishing a PARTNER audience from a CUSTOMER one — which
 * would let `partner-shareable` refuse a customer share — is NOT built, and that
 * is the operator's call, not an oversight. It is also not currently buildable honestly:
 * cb-main `accounts` carries no partner/customer classification column (verified
 * 2026-08-06 — the only related column is `industry`), and the `partner` signal
 * lives in wiki tags and `domain_wall`, which this surface cannot read. A
 * heuristic here would silently mislabel real accounts. Revisiting this needs an
 * account-classification column first, not more code in this function.
 */
export function shareAudienceAllowed(
  confidentiality: string,
): { allowed: boolean; reason?: string } {
  if (confidentiality === "internal") {
    return {
      allowed: false,
      reason:
        "file is classified 'internal' — it may not be recorded as shared with an external contact or account. " +
        "Reclassify to 'partner-shareable' or 'customer-shareable' first (D-the operator-1).",
    };
  }
  if (!CONFIDENTIALITY.includes(confidentiality as typeof CONFIDENTIALITY[number])) {
    return { allowed: false, reason: `unknown confidentiality label '${confidentiality}'` };
  }
  return { allowed: true };
}

/** Resolve the signed-URL TTL from config; fall back to the in-code map. */
export async function resolveTtlSeconds(
  serviceSb: SupabaseClient,
  confidentiality: string,
  requested?: number | null,
): Promise<{ ttl: number; source: string }> {
  let map: Record<string, number> = SIGNED_URL_TTL_FALLBACK_SECONDS;
  let source = "fallback:code";
  try {
    const { data } = await serviceSb
      .from("app_settings")
      .select("value")
      .eq("key", SIGNED_URL_TTL_CONFIG_KEY)
      .maybeSingle();
    if (data?.value) {
      const parsed = JSON.parse(String(data.value)) as Record<string, unknown>;
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) clean[k] = Math.floor(n);
      }
      if (Object.keys(clean).length) {
        map = clean;
        source = `app_settings:${SIGNED_URL_TTL_CONFIG_KEY}`;
      }
    }
  } catch {
    /* config unreadable → in-code fallback; never hard-fail a download */
  }
  const configured = map[confidentiality] ?? map["internal"] ?? SIGNED_URL_TTL_FALLBACK_SECONDS.internal;
  // A caller may ask for LESS, never more: the config value is the ceiling for
  // this classification, so a caller cannot widen its own exposure window.
  if (requested && Number.isFinite(requested) && requested > 0) {
    return { ttl: Math.min(Math.floor(requested), configured), source: `${source}(clamped)` };
  }
  return { ttl: configured, source };
}

/** Fetch a files row the caller owns; null when missing or another owner's. */
async function ownedFile(ctx: FileToolCtx, fileId: string, owner: string) {
  const { data, error } = await ctx.serviceSb
    .from("files")
    .select("id, owner_user_id, storage_path, file_name, mime_type, size_bytes, sha256, version, family_slug, domain, confidentiality, supersedes_file_id, metadata, created_at")
    .eq("id", fileId)
    .eq("owner_user_id", owner)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

/** Look up one object's storage metadata (size/mimetype) without downloading it. */
async function statObject(
  ctx: FileToolCtx,
  objectKey: string,
): Promise<{ found: boolean; size?: number }> {
  const idx = objectKey.lastIndexOf("/");
  const dir = idx >= 0 ? objectKey.slice(0, idx) : "";
  const base = idx >= 0 ? objectKey.slice(idx + 1) : objectKey;
  const { data, error } = await ctx.serviceSb.storage
    .from(DELIVERABLES_BUCKET)
    .list(dir, { limit: 100, search: base });
  if (error) throw error;
  const hit = (data ?? []).find((o: { name: string }) => o.name === base) as
    | { name: string; metadata?: { size?: number } }
    | undefined;
  if (!hit) return { found: false };
  return { found: true, size: Number(hit.metadata?.size ?? NaN) };
}

/**
 * cb-main `search_entities.record_table` is PLURAL (`accounts`); `file_links.entity_type`
 * is SINGULAR (`account`) and CHECK-enforced. This is the documented literal-discipline
 * landmine (§ "The `entity_type` literal discipline"), so the translation lives in exactly
 * one place. Returns null for a table with no file_links literal.
 */
export function fileLinkEntityTypeOf(recordTable: string): string | null {
  const m: Record<string, string> = {
    accounts: "account",
    contacts: "contact",
    deals: "deal",
    projects: "project",
    campaigns: "campaign",
    products: "product",
    activities: "activity",
    tasks: "task",
  };
  return m[String(recordTable ?? "").toLowerCase()] ?? null;
}

/**
 * The `files` block for entity_get (§6): the most recent 10 links + a share count.
 *
 * ELIDED unless the caller carries `files:read` — entity_get's own `required_scopes`
 * stays `[]`, so an unscoped caller sees the tool behave exactly as it does today.
 * Widening entity_get's scopes would break every existing caller.
 *
 * Never throws: entity_get is a hot read path, and a files-block failure must degrade
 * to "no block" rather than fail the whole entity card.
 */
export async function filesBlockForEntity(
  serviceSb: SupabaseClient,
  recordTable: string,
  recordId: string,
  ownerUserId: string,
): Promise<Record<string, unknown> | null> {
  const entityType = fileLinkEntityTypeOf(recordTable);
  if (!entityType || !recordId) return null;
  try {
    const { data: links, error } = await serviceSb
      .from("file_links")
      .select(
        "link_kind, label, created_at, files!inner(id, file_name, mime_type, size_bytes, version, family_slug, domain, confidentiality, metadata, owner_user_id)",
      )
      .eq("entity_type", entityType)
      .eq("entity_id", recordId)
      .eq("files.owner_user_id", ownerUserId)
      .order("created_at", { ascending: false })
      .limit(10);
    if (error) throw error;

    const recent = (links ?? [])
      .map((l: Record<string, unknown>) => ({ link: l, file: l.files as Record<string, unknown> }))
      .filter(({ file }: { file: Record<string, unknown> }) => ((file.metadata as Record<string, unknown> | null)?.state ?? "ready") === "ready")
      .map(({ link, file }: { link: Record<string, unknown>; file: Record<string, unknown> }) => ({
        file_id: file.id,
        file_name: file.file_name,
        mime_type: file.mime_type,
        size_bytes: file.size_bytes,
        version: file.version,
        family_slug: file.family_slug,
        domain: file.domain,
        confidentiality: file.confidentiality,
        link_kind: link.link_kind,
        label: link.label,
        linked_at: link.created_at,
      }));

    let shareCount = 0;
    if (entityType === "contact" || entityType === "account") {
      const col = entityType === "contact" ? "contact_id" : "account_id";
      const { count, error: shErr } = await serviceSb
        .from("file_shares")
        .select("id, files!inner(owner_user_id)", { count: "exact", head: true })
        .eq(col, recordId)
        .eq("files.owner_user_id", ownerUserId);
      if (shErr) throw shErr;
      shareCount = count ?? 0;
    }

    return { recent, count: recent.length, share_count: shareCount };
  } catch (e) {
    console.error("[mcp] entity_get files block", e);
    return null;
  }
}

export const FILE_TOOLS: Record<string, FileToolDef> = {
  file_reserve: {
    scopes: ["files:write"],
    description:
      "Step 1 of the three-step upload contract: sha256 dedup BEFORE any byte moves, then mint a 'reserved' files row + a signed upload URL. On a hash hit against UNIQUE(owner_user_id, sha256) it returns {status:'exists', file_id} and NO upload URL — link that file instead of re-uploading. Bytes are PUT to upload_url outside the MCP channel (there is no base64 path); then call file_commit.",
    inputSchema: {
      type: "object",
      properties: {
        sha256: { type: "string", description: "Hex sha256 of the bytes, computed client-side (64 hex chars)" },
        file_name: { type: "string", description: "Human file name incl. extension, e.g. dq360-one-pager.pptx" },
        mime_type: { type: "string" },
        size_bytes: { type: "integer", minimum: 1 },
        domain: { type: "string", enum: ["ld", "cb", "shared"] },
        family_slug: { type: "string", description: "The deliverable FAMILY, stable across versions (e.g. dq360-one-pager)" },
        version: { type: "integer", minimum: 1, description: "Omit to auto-increment within the family" },
        supersedes_file_id: { type: "string", description: "The prior version's file_id (version chaining)" },
        confidentiality: { type: "string", enum: [...CONFIDENTIALITY], default: "internal" },
      },
      required: ["sha256", "file_name", "size_bytes", "domain", "family_slug"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };

      const sha = str(ctx.args.sha256).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha)) {
        return { ok: false, error: "invalid_arguments", message: "sha256 must be 64 hex characters" };
      }
      const fileName = str(ctx.args.file_name);
      if (!fileName) return { ok: false, error: "invalid_arguments", message: "file_name is required" };
      const sizeBytes = Number(ctx.args.size_bytes ?? 0);
      if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
        return { ok: false, error: "invalid_arguments", message: "size_bytes must be a positive integer" };
      }
      const domain = str(ctx.args.domain).toLowerCase();
      if (!["ld", "cb", "shared"].includes(domain)) {
        return { ok: false, error: "invalid_arguments", message: "domain must be one of ld | cb | shared" };
      }
      const familySlug = slugify(str(ctx.args.family_slug));
      if (!familySlug) return { ok: false, error: "invalid_arguments", message: "family_slug is required" };
      const confidentiality = str(ctx.args.confidentiality) || "internal";
      if (!CONFIDENTIALITY.includes(confidentiality as typeof CONFIDENTIALITY[number])) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: `confidentiality must be one of ${CONFIDENTIALITY.join(" | ")}`,
        };
      }

      // ── DEDUP FIRST — before a single byte moves (§10.1). ──────────────
      const { data: dupe, error: dupeErr } = await ctx.serviceSb
        .from("files")
        .select("id, storage_path, file_name, version, family_slug, metadata")
        .eq("owner_user_id", owner)
        .eq("sha256", sha)
        .maybeSingle();
      if (dupeErr) throw dupeErr;
      if (dupe) {
        return {
          ok: true,
          status: "exists",
          file_id: dupe.id,
          storage_path: dupe.storage_path,
          file_name: dupe.file_name,
          family_slug: dupe.family_slug,
          version: dupe.version,
          state: (dupe.metadata as Record<string, unknown> | null)?.state ?? null,
          message:
            "These exact bytes are already registered. Do NOT upload — call file_link on this file_id instead.",
        };
      }

      // Version: explicit, else next in the family (monotonic per §1/§2).
      let version = Number(ctx.args.version ?? 0);
      if (!Number.isFinite(version) || version < 1) {
        const { data: last, error: lastErr } = await ctx.serviceSb
          .from("files")
          .select("version")
          .eq("owner_user_id", owner)
          .eq("family_slug", familySlug)
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (lastErr) throw lastErr;
        version = Number(last?.version ?? 0) + 1;
      }

      const supersedes = str(ctx.args.supersedes_file_id) || null;
      if (supersedes) {
        const prior = await ownedFile(ctx, supersedes, owner);
        if (!prior) {
          return {
            ok: false,
            error: "invalid_arguments",
            message: "supersedes_file_id does not resolve to a file you own",
          };
        }
      }

      const storagePath =
        `${DELIVERABLES_BUCKET}/${domain}/${familySlug}/v${String(version).padStart(3, "0")}__${slugify(fileName)}.${extOf(fileName)}`;
      const nowIso = new Date().toISOString();

      const { data: row, error: insErr } = await ctx.serviceSb
        .from("files")
        .insert({
          owner_user_id: owner,
          storage_path: storagePath,
          file_name: fileName,
          mime_type: str(ctx.args.mime_type) || null,
          size_bytes: Math.floor(sizeBytes),
          sha256: sha,
          version,
          family_slug: familySlug,
          domain,
          confidentiality,
          supersedes_file_id: supersedes,
          // metadata.state is the in-flight marker (§10.1). S1–S3 scope to
          // 'ready', so an upload in progress never trips a health alarm, and
          // S5 reaps a 'reserved' row older than an hour.
          metadata: {
            state: "reserved",
            reserved_at: nowIso,
            upload_url_expires_at: new Date(Date.now() + SIGNED_UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
          },
        })
        .select("id, storage_path")
        .single();
      if (insErr) throw insErr;
      if (!row?.id) throw new Error("file_reserve: insert returned no row");

      const { data: signed, error: signErr } = await ctx.serviceSb.storage
        .from(DELIVERABLES_BUCKET)
        .createSignedUploadUrl(objectKeyOf(storagePath));
      if (signErr || !signed?.signedUrl) {
        // Leave the row 'reserved' rather than deleting it: reserved rows are
        // invisible to every read surface and self-reap (S5). Failing toward
        // the quiet failure is the whole point of reserve-then-upload (§10.1).
        return {
          ok: false,
          error: "signed_upload_url_failed",
          file_id: row.id,
          message: signErr ? String(signErr.message ?? signErr) : "storage returned no signed upload URL",
        };
      }

      return {
        ok: true,
        status: "reserved",
        file_id: row.id,
        storage_path: storagePath,
        upload_url: signed.signedUrl,
        upload_token: signed.token,
        // The REAL platform expiry (2h, fixed by Supabase) — not the 30 min the
        // design asked for, which this API cannot express. See the constant's doc.
        upload_url_expires_at: new Date(Date.now() + SIGNED_UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
        upload_url_ttl_seconds: SIGNED_UPLOAD_URL_TTL_SECONDS,
        version,
        family_slug: familySlug,
        confidentiality,
        next: "PUT the bytes to upload_url, then call file_commit(file_id).",
      };
    },
  },

  file_commit: {
    scopes: ["files:write"],
    description:
      "Step 3 of the three-step upload contract: verify the object exists in the deliverables bucket and its size matches the reserved row, then flip metadata.state reserved -> ready. A file is invisible to every read surface until this succeeds.",
    inputSchema: {
      type: "object",
      properties: { file_id: { type: "string" } },
      required: ["file_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      if (!fileId) return { ok: false, error: "invalid_arguments", message: "file_id is required" };

      const row = await ownedFile(ctx, fileId, owner);
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };

      const meta = (row.metadata as Record<string, unknown> | null) ?? {};
      if (meta.state === "ready") {
        return { ok: true, status: "ready", file_id: fileId, already: true, storage_path: row.storage_path };
      }

      const stat = await statObject(ctx, objectKeyOf(String(row.storage_path)));
      if (!stat.found) {
        return {
          ok: false,
          error: "object_missing",
          file_id: fileId,
          storage_path: row.storage_path,
          message: "No object at storage_path — upload the bytes to the signed URL before committing.",
        };
      }
      if (Number.isFinite(stat.size) && Number(row.size_bytes) !== stat.size) {
        return {
          ok: false,
          error: "size_mismatch",
          file_id: fileId,
          expected_size_bytes: row.size_bytes,
          actual_size_bytes: stat.size,
          message: "Uploaded object size does not match the reserved size_bytes; row left 'reserved'.",
        };
      }

      const { error: upErr } = await ctx.serviceSb
        .from("files")
        .update({ metadata: { ...meta, state: "ready", committed_at: new Date().toISOString() } })
        .eq("id", fileId)
        .eq("owner_user_id", owner);
      if (upErr) throw upErr;

      return {
        ok: true,
        status: "ready",
        file_id: fileId,
        storage_path: row.storage_path,
        size_bytes: stat.size,
      };
    },
  },

  file_link: {
    scopes: ["files:write"],
    description:
      "Write one file_links row: output-of (this artifact was PRODUCED BY that work) or attached-to (relevant to that record without being its product). Idempotent on (file_id, entity_type, entity_id, link_kind). entity_type literals are SINGULAR.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string" },
        entity_type: { type: "string", enum: [...ENTITY_TYPES] },
        entity_id: { type: "string" },
        link_kind: { type: "string", enum: [...LINK_KINDS], default: "attached-to" },
        label: { type: "string" },
      },
      required: ["file_id", "entity_type", "entity_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      const entityType = str(ctx.args.entity_type).toLowerCase();
      const entityId = str(ctx.args.entity_id);
      const linkKind = str(ctx.args.link_kind) || "attached-to";

      if (!fileId || !entityId) {
        return { ok: false, error: "invalid_arguments", message: "file_id and entity_id are required" };
      }
      if (!ENTITY_TYPES.includes(entityType as typeof ENTITY_TYPES[number])) {
        return { ok: false, error: "invalid_arguments", message: `entity_type must be one of ${ENTITY_TYPES.join(" | ")}` };
      }
      if (!LINK_KINDS.includes(linkKind as typeof LINK_KINDS[number])) {
        return { ok: false, error: "invalid_arguments", message: `link_kind must be one of ${LINK_KINDS.join(" | ")}` };
      }
      const row = await ownedFile(ctx, fileId, owner);
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };

      const { data, error } = await ctx.serviceSb
        .from("file_links")
        .upsert(
          {
            file_id: fileId,
            entity_type: entityType,
            entity_id: entityId,
            link_kind: linkKind,
            label: str(ctx.args.label) || null,
          },
          { onConflict: "file_id,entity_type,entity_id,link_kind", ignoreDuplicates: true },
        )
        .select("id")
        .maybeSingle();
      if (error) throw error;

      return {
        ok: true,
        file_id: fileId,
        entity_type: entityType,
        entity_id: entityId,
        link_kind: linkKind,
        link_id: data?.id ?? null,
        already_linked: !data,
      };
    },
  },

  file_unlink: {
    scopes: ["files:write"],
    description:
      "Remove ONE file_links row. Never deletes the file itself, its other links, or any share history — there is no file_delete in this surface by design.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string" },
        entity_type: { type: "string", enum: [...ENTITY_TYPES] },
        entity_id: { type: "string" },
        link_kind: { type: "string", enum: [...LINK_KINDS], description: "Omit to remove both kinds for this pair" },
      },
      required: ["file_id", "entity_type", "entity_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      const entityType = str(ctx.args.entity_type).toLowerCase();
      const entityId = str(ctx.args.entity_id);
      const linkKind = str(ctx.args.link_kind);

      if (!fileId || !entityId) {
        return { ok: false, error: "invalid_arguments", message: "file_id and entity_id are required" };
      }
      const row = await ownedFile(ctx, fileId, owner);
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };

      let q = ctx.serviceSb
        .from("file_links")
        .delete()
        .eq("file_id", fileId)
        .eq("entity_type", entityType)
        .eq("entity_id", entityId);
      if (linkKind) q = q.eq("link_kind", linkKind);
      const { data, error } = await q.select("id, link_kind");
      if (error) throw error;

      return { ok: true, file_id: fileId, removed: (data ?? []).length, links: data ?? [] };
    },
  },

  file_share_record: {
    scopes: ["files:write"],
    description:
      "LEDGER ONLY — append one file_shares row recording a share that ALREADY happened. THIS TOOL TRANSMITS NOTHING TO ANYONE. A draft is not a share: for the Gmail path, call this only after the operator confirms the send. Refuses when the file's confidentiality label forbids the audience (D-the operator-1). account_id auto-fills from the contact by DB trigger.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string" },
        contact_id: { type: "string", description: "Target contact; account_id auto-fills from this contact" },
        account_id: { type: "string", description: "Target account (first-class: e.g. a partner Slack channel)" },
        shared_at: { type: "string", description: "ISO-8601 instant the share ACTUALLY happened; defaults to now" },
        shared_via: { type: "string", enum: [...SHARED_VIA] },
        note: { type: "string" },
        metadata: { type: "object", description: "e.g. {gmail_thread_id, signed_url_expires_at}" },
      },
      required: ["file_id", "shared_via"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      const contactId = str(ctx.args.contact_id) || null;
      const accountId = str(ctx.args.account_id) || null;
      const sharedVia = str(ctx.args.shared_via);

      if (!fileId) return { ok: false, error: "invalid_arguments", message: "file_id is required" };
      if (!contactId && !accountId) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: "at least one of contact_id or account_id is required (file_shares_target_present)",
        };
      }
      if (!SHARED_VIA.includes(sharedVia as typeof SHARED_VIA[number])) {
        return { ok: false, error: "invalid_arguments", message: `shared_via must be one of ${SHARED_VIA.join(" | ")}` };
      }

      const row = await ownedFile(ctx, fileId, owner);
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };

      const meta = (row.metadata as Record<string, unknown> | null) ?? {};
      if (meta.state !== "ready") {
        return {
          ok: false,
          error: "not_ready",
          message: "file is still 'reserved' — commit the upload before recording a share of it.",
        };
      }

      const gate = shareAudienceAllowed(String(row.confidentiality ?? "internal"));
      if (!gate.allowed) {
        return { ok: false, error: "confidentiality_forbidden", file_id: fileId, confidentiality: row.confidentiality, message: gate.reason };
      }

      const { data, error } = await ctx.serviceSb
        .from("file_shares")
        .insert({
          file_id: fileId,
          contact_id: contactId,
          account_id: accountId, // null → filled from the contact by trg_file_shares_fill_account
          shared_at: str(ctx.args.shared_at) || new Date().toISOString(),
          shared_via: sharedVia,
          shared_by: owner,
          note: str(ctx.args.note) || null,
          metadata: (ctx.args.metadata as Record<string, unknown>) ?? {},
        })
        .select("id, file_id, contact_id, account_id, shared_at, shared_via")
        .single();
      if (error) throw error;

      return { ok: true, share: data, ledger_only: true };
    },
  },

  files_for_entity: {
    scopes: ["files:read"],
    description:
      "Links + share ledger for one record: every ready file linked to it (with link_kind), plus the shares recorded against it. entity_type literals are SINGULAR.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: { type: "string", enum: [...ENTITY_TYPES] },
        entity_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        include_shares: { type: "boolean", default: true },
      },
      required: ["entity_type", "entity_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const entityType = str(ctx.args.entity_type).toLowerCase();
      const entityId = str(ctx.args.entity_id);
      if (!ENTITY_TYPES.includes(entityType as typeof ENTITY_TYPES[number]) || !entityId) {
        return { ok: false, error: "invalid_arguments", message: "entity_type (singular) and entity_id are required" };
      }
      const limit = Math.min(200, Math.max(1, Number(ctx.args.limit ?? 50)));

      const { data: links, error } = await ctx.serviceSb
        .from("file_links")
        .select(
          "id, link_kind, label, created_at, files!inner(id, file_name, mime_type, size_bytes, version, family_slug, domain, confidentiality, storage_path, metadata, owner_user_id, created_at)",
        )
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .eq("files.owner_user_id", owner)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;

      const rows = (links ?? [])
        .map((l: Record<string, unknown>) => {
          const f = l.files as Record<string, unknown>;
          return { link: l, file: f };
        })
        // Only 'ready' files surface — a reserved (in-flight or abandoned)
        // upload must never appear as a deliverable (§10.1).
        .filter(({ file }: { file: Record<string, unknown> }) => ((file.metadata as Record<string, unknown> | null)?.state ?? "ready") === "ready")
        .map(({ link, file }: { link: Record<string, unknown>; file: Record<string, unknown> }) => ({
          file_id: file.id,
          file_name: file.file_name,
          mime_type: file.mime_type,
          size_bytes: file.size_bytes,
          version: file.version,
          family_slug: file.family_slug,
          domain: file.domain,
          confidentiality: file.confidentiality,
          storage_path: file.storage_path,
          link_kind: link.link_kind,
          label: link.label,
          linked_at: link.created_at,
        }));

      const out: Record<string, unknown> = { ok: true, entity_type: entityType, entity_id: entityId, files: rows, count: rows.length };

      if (ctx.args.include_shares !== false && (entityType === "contact" || entityType === "account")) {
        const col = entityType === "contact" ? "contact_id" : "account_id";
        const { data: shares, error: shErr } = await ctx.serviceSb
          .from("file_shares")
          .select("id, file_id, contact_id, account_id, shared_at, shared_via, note, files!inner(file_name, owner_user_id)")
          .eq(col, entityId)
          .eq("files.owner_user_id", owner)
          .order("shared_at", { ascending: false })
          .limit(limit);
        if (shErr) throw shErr;
        out.shares = (shares ?? []).map((s: Record<string, unknown>) => ({
          share_id: s.id,
          file_id: s.file_id,
          file_name: (s.files as Record<string, unknown>)?.file_name,
          contact_id: s.contact_id,
          account_id: s.account_id,
          shared_at: s.shared_at,
          shared_via: s.shared_via,
          note: s.note,
        }));
        out.share_count = (out.shares as unknown[]).length;
      }
      return out;
    },
  },

  file_signed_url: {
    scopes: ["files:read"],
    description:
      "Mint a short-lived signed download URL. TTL is CONFIG keyed off the file's confidentiality label (app_settings.files.signed_url_ttl_seconds), NOT a constant in this handler — 7 days shareable / 1 hour internal per D-the operator-2 (the operator, 2026-08-06). A caller may request a SHORTER ttl_seconds; a longer one is clamped to the configured ceiling.",
    inputSchema: {
      type: "object",
      properties: {
        file_id: { type: "string" },
        ttl_seconds: { type: "integer", minimum: 1, description: "Optional shorter TTL; clamped to the configured ceiling" },
        download: { type: "boolean", default: false, description: "Force a download response rather than inline render" },
      },
      required: ["file_id"],
    },
    async run(ctx) {
      const owner = ownerOf(ctx);
      if (!owner) return { ok: false, error: "auth", message: "no owner for this token" };
      const fileId = str(ctx.args.file_id);
      if (!fileId) return { ok: false, error: "invalid_arguments", message: "file_id is required" };

      const row = await ownedFile(ctx, fileId, owner);
      if (!row) return { ok: false, error: "not_found", message: "no such file for this owner" };

      const meta = (row.metadata as Record<string, unknown> | null) ?? {};
      if (meta.state !== "ready") {
        return { ok: false, error: "not_ready", file_id: fileId, message: "file is still 'reserved' — nothing to download yet." };
      }

      const { ttl, source } = await resolveTtlSeconds(
        ctx.serviceSb,
        String(row.confidentiality ?? "internal"),
        ctx.args.ttl_seconds == null ? null : Number(ctx.args.ttl_seconds),
      );

      const { data, error } = await ctx.serviceSb.storage
        .from(DELIVERABLES_BUCKET)
        .createSignedUrl(objectKeyOf(String(row.storage_path)), ttl, ctx.args.download === true ? { download: String(row.file_name) } : undefined);
      if (error) throw error;
      if (!data?.signedUrl) {
        return { ok: false, error: "sign_failed", file_id: fileId, message: "storage returned no signed URL" };
      }

      return {
        ok: true,
        file_id: fileId,
        file_name: row.file_name,
        confidentiality: row.confidentiality,
        signed_url: data.signedUrl,
        ttl_seconds: ttl,
        ttl_source: source,
        expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
        ttl_policy: "Per D-the operator-2 (the operator, 2026-08-06): 7d customer/partner-shareable, 1h internal. Retune via app_settings.files.signed_url_ttl_seconds.",
      };
    },
  },
};
