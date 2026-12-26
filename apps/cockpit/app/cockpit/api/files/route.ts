import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { attachFileToEntity, listFilesForEntity } from "@/lib/filesAttach";
import { attachGooseMessageFile, gooseUploadDomain, UUID_RE } from "@/lib/goose/server";

/** GET /cockpit/api/files?entity_type=&entity_id=&limit= */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const entityType = url.searchParams.get("entity_type") || "";
  const entityId = url.searchParams.get("entity_id") || "";
  if (!entityType || !entityId) return jsonErr("entity_type and entity_id required");
  try {
    const files = await listFilesForEntity(
      auth.sb,
      auth.user.id,
      entityType,
      entityId,
      Number(url.searchParams.get("limit") || 50),
    );
    return jsonOk({ ok: true, files });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/files — multipart attach.
 * fields: file, entity_type, entity_id, domain?, family_slug?, link_kind?
 *
 * entity_type 'goose_message' (design §5.3 Uploads, T#######) stores the file
 * tagged to the pending Goose message, with no file link.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return jsonErr("file required");
    const entityType = String(form.get("entity_type") || "");
    const entityId = String(form.get("entity_id") || "");
    const domain = String(form.get("domain") || "shared");
    const familySlug = form.get("family_slug")
      ? String(form.get("family_slug"))
      : undefined;
    const linkKindRaw = String(form.get("link_kind") || "attached-to");
    const linkKind = linkKindRaw === "output-of" ? "output-of" : "attached-to";

    const buf = Buffer.from(await file.arrayBuffer());

    if (entityType === "goose_message") {
      if (!UUID_RE.test(entityId)) return jsonErr("entity_id must be the pending message uuid");
      try {
        const attached = await attachGooseMessageFile(auth.sb, auth.user.id, {
          bytes: buf,
          fileName: file.name || "upload.bin",
          mimeType: file.type || null,
          messageId: entityId,
        });
        return jsonOk({ ok: true, file: attached }, { status: 201 });
      } catch (e) {
        return jsonErr(`${e instanceof Error ? e.message : String(e)}. Open a record to attach.`, 409);
      }
    }

    // A Goose upload on a record (review finding 3, PR #2732): the side of the wall is the
    // record's own, decided in SQL, never the form's `domain` (which defaults to shared).
    let attachDomain = domain;
    const gooseMsgId = String(form.get("goose_client_msg_id") || "");
    if (gooseMsgId) {
      if (!UUID_RE.test(gooseMsgId)) return jsonErr("goose_client_msg_id must be a uuid");
      if (!UUID_RE.test(entityId)) return jsonErr("entity_id must be a uuid");
      try {
        const side = await gooseUploadDomain(auth.sb, { messageId: gooseMsgId, table: entityType, id: entityId });
        if (side === null) return jsonErr("this record has no LD/CB side yet, so Goose cannot store a file on it", 409);
        attachDomain = side;
      } catch (e) {
        return jsonErr(e instanceof Error ? e.message : String(e), 403);
      }
    }

    const attached = await attachFileToEntity(auth.sb, auth.user.id, {
      bytes: buf,
      fileName: file.name || "upload.bin",
      mimeType: file.type || null,
      domain: attachDomain,
      entityType,
      entityId,
      familySlug,
      linkKind,
    });
    return jsonOk({ ok: true, file: attached }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
