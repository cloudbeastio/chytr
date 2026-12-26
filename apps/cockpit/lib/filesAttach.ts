/**
 * Session-JWT file attach helpers for Cockpit (reserve → upload → commit → link).
 * Mirrors MCP fileTools three-step contract without needing service_role —
 * the operator is is_owner() so storage + files RLS already allow the path.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";

type Sb = SupabaseClient;

const DELIVERABLES_BUCKET = "deliverables";
const FILE_ENTITY_TYPES = new Set([
  "campaign",
  "account",
  "contact",
  "deal",
  "product",
  "project",
  "activity",
  "task",
]);

export type AttachedFileRow = {
  link_id: string;
  link_kind: string;
  label: string | null;
  linked_at: string;
  file_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  version: number;
  family_slug: string;
  domain: string | null;
  confidentiality: string;
};

function errMsg(error: { message?: string } | null, fallback: string): string {
  return error?.message || fallback;
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "file"
  );
}

function extOf(fileName: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return m ? m[1].toLowerCase() : "bin";
}

function objectKeyOf(storagePath: string): string {
  const p = storagePath.trim().replace(/^\/+/, "");
  return p.startsWith(`${DELIVERABLES_BUCKET}/`)
    ? p.slice(DELIVERABLES_BUCKET.length + 1)
    : p;
}

/** Map Cockpit/task domain (CB|LD|shared) → files.domain (cb|ld|shared). */
export function filesDomainOf(domain: string | null | undefined): "cb" | "ld" | "shared" {
  const d = (domain || "shared").trim().toLowerCase();
  if (d === "cb" || d === "ld") return d;
  return "shared";
}

export function assertFileEntityType(entityType: string): string {
  const t = entityType.trim().toLowerCase();
  if (!FILE_ENTITY_TYPES.has(t)) {
    throw new Error(`entity_type must be one of ${[...FILE_ENTITY_TYPES].join(" | ")}`);
  }
  return t;
}

export async function listFilesForEntity(
  sb: Sb,
  ownerUserId: string,
  entityType: string,
  entityId: string,
  limit = 50,
): Promise<AttachedFileRow[]> {
  const et = assertFileEntityType(entityType);
  const { data, error } = await sb
    .from("file_links")
    .select(
      "id, link_kind, label, created_at, files!inner(id, file_name, mime_type, size_bytes, version, family_slug, domain, confidentiality, metadata, owner_user_id)",
    )
    .eq("entity_type", et)
    .eq("entity_id", entityId)
    .eq("files.owner_user_id", ownerUserId)
    .order("created_at", { ascending: false })
    .limit(Math.min(200, Math.max(1, limit)));
  if (error) throw new Error(errMsg(error, "files_for_entity failed"));

  const rows: AttachedFileRow[] = [];
  for (const link of data ?? []) {
    const file = (link as { files?: Record<string, unknown> | Record<string, unknown>[] }).files;
    const f = Array.isArray(file) ? file[0] : file;
    if (!f) continue;
    const meta = (f.metadata as Record<string, unknown> | null) ?? {};
    if ((meta.state ?? "ready") !== "ready") continue;
    rows.push({
      link_id: String((link as { id: string }).id),
      link_kind: String((link as { link_kind: string }).link_kind),
      label: ((link as { label?: string | null }).label ?? null) as string | null,
      linked_at: String((link as { created_at: string }).created_at),
      file_id: String(f.id),
      file_name: String(f.file_name),
      mime_type: (f.mime_type as string | null) ?? null,
      size_bytes: Number(f.size_bytes ?? 0),
      version: Number(f.version ?? 1),
      family_slug: String(f.family_slug ?? ""),
      domain: (f.domain as string | null) ?? null,
      confidentiality: String(f.confidentiality ?? "internal"),
    });
  }
  return rows;
}

export async function signedDownloadUrl(
  sb: Sb,
  ownerUserId: string,
  fileId: string,
  ttlSeconds = 3600,
): Promise<{ url: string; expires_in: number }> {
  const { data: row, error } = await sb
    .from("files")
    .select("id, storage_path, owner_user_id, metadata")
    .eq("id", fileId)
    .eq("owner_user_id", ownerUserId)
    .maybeSingle();
  if (error) throw new Error(errMsg(error, "file lookup failed"));
  if (!row) throw new Error("file not found");
  const meta = (row.metadata as Record<string, unknown> | null) ?? {};
  if ((meta.state ?? "ready") !== "ready") {
    throw new Error("file is not ready");
  }
  const ttl = Math.min(604800, Math.max(60, Math.floor(ttlSeconds)));
  const { data, error: signErr } = await sb.storage
    .from(DELIVERABLES_BUCKET)
    .createSignedUrl(objectKeyOf(String(row.storage_path)), ttl);
  if (signErr || !data?.signedUrl) {
    throw new Error(errMsg(signErr, "signed url failed"));
  }
  return { url: data.signedUrl, expires_in: ttl };
}

export type StoredFile = {
  file_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  version: number;
  family_slug: string;
  domain: string | null;
  confidentiality: string;
  storage_path: string;
  reused: boolean;
};

/**
 * The one session-side file_reserve -> upload -> file_commit path (mirrors MCP
 * fileTools). sha256 dedup per owner first; a prior abandoned reserve of the
 * same bytes is finished, not duplicated. No link is written here.
 *
 * `domain` is the files wall value. null = unknown side (denied by Goose under
 * any wall), used when a caller has no record to inherit a side from.
 */
export async function reserveUploadCommit(
  sb: Sb,
  ownerUserId: string,
  input: {
    bytes: Buffer;
    fileName: string;
    mimeType?: string | null;
    domain: "cb" | "ld" | "shared" | null;
    familySlug?: string;
    source?: string;
    extraMetadata?: Record<string, unknown>;
  },
): Promise<StoredFile> {
  const fileName = input.fileName.trim();
  if (!fileName) throw new Error("file_name required");
  const sizeBytes = input.bytes.byteLength;
  if (sizeBytes <= 0) throw new Error("empty file");
  if (sizeBytes > 50 * 1024 * 1024) throw new Error("file too large (50MB max)");

  const sha = createHash("sha256").update(input.bytes).digest("hex");
  const domain = input.domain;
  const familySlug = slugify(input.familySlug || fileName);
  const source = input.source || "cockpit";
  const extra = input.extraMetadata ?? {};

  // Dedup first — same as file_reserve.
  const { data: dupe, error: dupeErr } = await sb
    .from("files")
    .select("id, storage_path, file_name, version, family_slug, mime_type, size_bytes, domain, confidentiality, metadata")
    .eq("owner_user_id", ownerUserId)
    .eq("sha256", sha)
    .maybeSingle();
  if (dupeErr) throw new Error(errMsg(dupeErr, "dedup lookup failed"));

  if (dupe) {
    const fileId = dupe.id as string;
    const storagePath = String(dupe.storage_path);
    const mimeType = (dupe.mime_type as string | null) ?? input.mimeType ?? null;
    const meta = (dupe.metadata as Record<string, unknown> | null) ?? {};
    if ((meta.state ?? "ready") !== "ready") {
      // Finish a prior abandoned reserve of these same bytes.
      const { error: upErr } = await sb.storage
        .from(DELIVERABLES_BUCKET)
        .upload(objectKeyOf(storagePath), input.bytes, {
          contentType: mimeType || "application/octet-stream",
          upsert: true,
        });
      if (upErr) throw new Error(errMsg(upErr, "storage upload failed"));
      const { error: commitErr } = await sb
        .from("files")
        .update({
          metadata: { ...meta, state: "ready", committed_at: new Date().toISOString() },
        })
        .eq("id", fileId)
        .eq("owner_user_id", ownerUserId);
      if (commitErr) throw new Error(errMsg(commitErr, "file_commit failed"));
    }
    return {
      file_id: fileId,
      file_name: String(dupe.file_name),
      mime_type: mimeType,
      size_bytes: Number(dupe.size_bytes ?? sizeBytes),
      version: Number(dupe.version ?? 1),
      family_slug: String(dupe.family_slug ?? familySlug),
      domain: (dupe.domain as string | null) ?? null,
      confidentiality: String(dupe.confidentiality ?? "internal"),
      storage_path: storagePath,
      reused: true,
    };
  }

  const mimeType = input.mimeType ?? null;
  const confidentiality = "internal";
  const { data: last, error: lastErr } = await sb
    .from("files")
    .select("version")
    .eq("owner_user_id", ownerUserId)
    .eq("family_slug", familySlug)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastErr) throw new Error(errMsg(lastErr, "version lookup failed"));
  const version = Number(last?.version ?? 0) + 1;
  // An unknown-side file lives under its own prefix, never under shared/.
  const storagePath = `${DELIVERABLES_BUCKET}/${domain ?? "unassigned"}/${familySlug}/v${String(version).padStart(3, "0")}__${slugify(fileName)}.${extOf(fileName)}`;
  const nowIso = new Date().toISOString();

  const { data: row, error: insErr } = await sb
    .from("files")
    .insert({
      owner_user_id: ownerUserId,
      storage_path: storagePath,
      file_name: fileName,
      mime_type: mimeType,
      size_bytes: sizeBytes,
      sha256: sha,
      version,
      family_slug: familySlug,
      domain,
      confidentiality,
      metadata: { ...extra, state: "reserved", reserved_at: nowIso, source },
    })
    .select("id")
    .single();
  if (insErr) throw new Error(errMsg(insErr, "file_reserve failed"));
  if (!row?.id) throw new Error("file_reserve returned no id");
  const fileId = row.id as string;

  const { error: upErr } = await sb.storage
    .from(DELIVERABLES_BUCKET)
    .upload(objectKeyOf(storagePath), input.bytes, {
      contentType: mimeType || "application/octet-stream",
      upsert: false,
    });
  if (upErr) throw new Error(errMsg(upErr, "storage upload failed"));

  const { error: commitErr } = await sb
    .from("files")
    .update({
      metadata: {
        ...extra,
        state: "ready",
        reserved_at: nowIso,
        committed_at: new Date().toISOString(),
        source,
      },
    })
    .eq("id", fileId)
    .eq("owner_user_id", ownerUserId);
  if (commitErr) throw new Error(errMsg(commitErr, "file_commit failed"));

  return {
    file_id: fileId,
    file_name: fileName,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    version,
    family_slug: familySlug,
    domain,
    confidentiality,
    storage_path: storagePath,
    reused: false,
  };
}

/**
 * Attach bytes to an entity: reserveUploadCommit (sha256 dedup -> upload if
 * new) -> link attached-to. Returns the linked file row.
 */
export async function attachFileToEntity(
  sb: Sb,
  ownerUserId: string,
  input: {
    bytes: Buffer;
    fileName: string;
    mimeType?: string | null;
    domain: string;
    entityType: string;
    entityId: string;
    familySlug?: string;
    linkKind?: "attached-to" | "output-of";
  },
): Promise<AttachedFileRow> {
  const entityType = assertFileEntityType(input.entityType);
  const entityId = input.entityId.trim();
  if (!entityId) throw new Error("entity_id required");
  const linkKind = input.linkKind === "output-of" ? "output-of" : "attached-to";

  const stored = await reserveUploadCommit(sb, ownerUserId, {
    bytes: input.bytes,
    fileName: input.fileName,
    mimeType: input.mimeType,
    domain: filesDomainOf(input.domain),
    familySlug: input.familySlug,
  });
  const fileId = stored.file_id;

  const { error: linkErr } = await sb.from("file_links").upsert(
    {
      file_id: fileId,
      entity_type: entityType,
      entity_id: entityId,
      link_kind: linkKind,
      label: null,
    },
    { onConflict: "file_id,entity_type,entity_id,link_kind", ignoreDuplicates: true },
  );
  if (linkErr) throw new Error(errMsg(linkErr, "file_link failed"));

  const { data: link, error: linkReadErr } = await sb
    .from("file_links")
    .select("id, link_kind, label, created_at")
    .eq("file_id", fileId)
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .eq("link_kind", linkKind)
    .limit(1)
    .maybeSingle();
  if (linkReadErr) throw new Error(errMsg(linkReadErr, "file_link read failed"));

  return {
    link_id: String(link?.id ?? ""),
    link_kind: linkKind,
    label: (link?.label as string | null) ?? null,
    linked_at: String(link?.created_at ?? new Date().toISOString()),
    file_id: fileId,
    file_name: stored.file_name,
    mime_type: stored.mime_type,
    size_bytes: stored.size_bytes,
    version: stored.version,
    family_slug: stored.family_slug,
    domain: stored.domain,
    confidentiality: stored.confidentiality,
  };
}
