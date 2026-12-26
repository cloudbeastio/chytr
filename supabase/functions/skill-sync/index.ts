/**
 * Drains pgmq `skill_sync_jobs`: uploads skill markdown to xAI Files, adds to collection with metadata.
 * Requires XAI_API_KEY, XAI_MANAGEMENT_API_KEY, XAI_SKILL_COLLECTION_ID.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecretSvc } from "../_shared/integrationSecret.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const BATCH = Math.min(Number(Deno.env.get("SKILL_SYNC_BATCH") ?? "8"), 50);

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "skill-sync" } },
  });
}

type SkillRow = {
  id: string;
  skill_name: string;
  category: string;
  version: string | null;
  content: string;
  last_updated: string;
  xai_file_id: string | null;
  xai_collection_id: string | null;
};

function log(evt: string, rest: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ evt, ...rest }));
}

async function deleteFromCollection(
  collectionId: string,
  fileId: string,
  mgmtKey: string,
): Promise<void> {
  const url =
    `https://management-api.x.ai/v1/collections/${encodeURIComponent(collectionId)}/documents/${encodeURIComponent(fileId)}`;
  const r = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${mgmtKey}` },
  });
  if (!r.ok && r.status !== 404) {
    const t = await r.text();
    throw new Error(`delete_collection_doc:${r.status}:${t}`);
  }
}

async function deleteFile(apiKey: string, fileId: string): Promise<void> {
  const r = await fetch(`https://api.x.ai/v1/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!r.ok && r.status !== 404) {
    const t = await r.text();
    throw new Error(`delete_file:${r.status}:${t}`);
  }
}

async function uploadFile(apiKey: string, skill: SkillRow): Promise<string> {
  const body = skill.content ?? "";
  const blob = new Blob([body], { type: "text/markdown" });
  const fd = new FormData();
  fd.append("file", blob, `${skill.id}.md`);
  fd.append("purpose", "assistants");
  const r = await fetch("https://api.x.ai/v1/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: fd,
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`upload_file:${r.status}:${raw}`);
  let j: { id?: string };
  try {
    j = JSON.parse(raw) as { id?: string };
  } catch {
    throw new Error(`upload_file_bad_json:${raw.slice(0, 200)}`);
  }
  const id = j.id;
  if (!id) throw new Error("upload_file_missing_id");
  return id;
}

async function addDocumentToCollection(
  collectionId: string,
  fileId: string,
  skill: SkillRow,
  mgmtKey: string,
): Promise<void> {
  const url =
    `https://management-api.x.ai/v1/collections/${encodeURIComponent(collectionId)}/documents/${encodeURIComponent(fileId)}`;
  const fields: Record<string, string> = {
    category: skill.category,
    "last-updated": new Date(skill.last_updated).toISOString(),
    "skill-name": skill.skill_name,
    version: skill.version ?? "",
    "external-id": skill.id,
  };
  const r = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${mgmtKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`add_document:${r.status}:${raw}`);
}

async function processOne(
  sb: SupabaseClient,
  skillId: string,
  apiKey: string,
  mgmtKey: string,
  collectionId: string,
): Promise<void> {
  const { data: rows, error } = await sb.from("skills").select("*").eq("id", skillId).limit(1);
  if (error) throw error;
  const skill = rows?.[0] as SkillRow | undefined;
  if (!skill) {
    log("skill_missing", { skillId });
    return;
  }

  let fileId = skill.xai_file_id;

  if (fileId) {
    await deleteFromCollection(collectionId, fileId, mgmtKey);
    await deleteFile(apiKey, fileId);
    fileId = null;
  }

  const newFileId = await uploadFile(apiKey, skill);
  await addDocumentToCollection(collectionId, newFileId, skill, mgmtKey);

  const { error: upErr } = await sb.from("skills").update({
    xai_file_id: newFileId,
    xai_collection_id: collectionId,
    sync_status: "synced",
    sync_error: null,
  }).eq("id", skill.id);
  if (upErr) throw upErr;
  log("skill_synced", { skill_id: skill.id, xai_file_id: newFileId });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  try {
    const apiKey = await getIntegrationSecretSvc("xai", "api_key");
    const mgmtKey = await getIntegrationSecretSvc("xai", "management_api_key");
    const collectionId = Deno.env.get("XAI_SKILL_COLLECTION_ID");
    if (!apiKey || !mgmtKey || !collectionId) {
      console.error("skill-sync missing XAI_API_KEY, XAI_MANAGEMENT_API_KEY, or XAI_SKILL_COLLECTION_ID");
      return new Response(JSON.stringify({ ok: false, error: "missing_xai_env" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const sb = svc();
    const { data: jobs, error: re } = await sb.rpc("skill_sync_jobs_read", {
      p_qty: BATCH,
      p_visibility_timeout: 120,
    });
    if (re) throw re;

    const list = (jobs ?? []) as {
      msg_id: number;
      message: { skill_id?: string; op?: string };
    }[];

    for (const row of list) {
      const msgId = row.msg_id;
      const raw = row.message as Record<string, unknown> | string | null | undefined;
      let msg: Record<string, unknown> = {};
      try {
        if (typeof raw === "string") msg = JSON.parse(raw) as Record<string, unknown>;
        else if (raw && typeof raw === "object") msg = raw as Record<string, unknown>;
      } catch { /* ignore */ }
      const skillId = typeof msg.skill_id === "string" ? msg.skill_id : null;
      if (!skillId) {
        await sb.rpc("skill_sync_jobs_delete", { p_msg_id: msgId });
        continue;
      }
      try {
        await processOne(sb, skillId, apiKey, mgmtKey, collectionId);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(JSON.stringify({ evt: "skill_sync_failed", skill_id: skillId, error: msg }));
        await sb.from("skills").update({ sync_status: "error", sync_error: msg.slice(0, 2000) }).eq(
          "id",
          skillId,
        );
      } finally {
        await sb.rpc("skill_sync_jobs_delete", { p_msg_id: msgId });
      }
    }

    return new Response(JSON.stringify({ ok: true, processed: list.length }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ ok: false, error: String(e) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
