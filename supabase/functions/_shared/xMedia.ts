// X media upload helpers (v2 endpoints, /2/media/upload).
// Free tier permits media uploads under media.write scope.
//
// Image (≤5MB): single-shot.
// GIF/Video: chunked INIT → APPEND → FINALIZE → poll STATUS.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export const X_MEDIA_UPLOAD = "https://api.x.com/2/media/upload";
export const X_MEDIA_METADATA = "https://api.x.com/2/media/metadata";

const FETCH_TIMEOUT_MS = 30_000;
const STATUS_POLL_TIMEOUT_MS = 90_000;
const STATUS_POLL_INTERVAL_MS = 2_000;
const APPEND_CHUNK_BYTES = 1 * 1024 * 1024;

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const VIDEO_MAX_BYTES = 15 * 1024 * 1024; // free-tier safe ceiling
const STORAGE_BUCKET = "marketing-media";

export type MediaRef = {
  storage_path: string;
  mime: string;
  alt_text?: string;
};

export type MediaUploadResult = {
  media_id: string;
  alt_text?: string;
};

export class XMediaError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

function categoryFor(mime: string): "tweet_image" | "tweet_gif" | "tweet_video" {
  const m = mime.toLowerCase();
  if (m === "image/gif") return "tweet_gif";
  if (m.startsWith("video/")) return "tweet_video";
  return "tweet_image";
}

async function downloadFromStorage(
  sb: SupabaseClient,
  storagePath: string,
): Promise<Uint8Array> {
  const { data, error } = await sb.storage.from(STORAGE_BUCKET).download(storagePath);
  if (error || !data) throw new Error(`media_download_failed: ${error?.message ?? "unknown"}`);
  const buf = await data.arrayBuffer();
  return new Uint8Array(buf);
}

async function authedForm(
  access: string,
  body: FormData | URLSearchParams,
): Promise<Response> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(X_MEDIA_UPLOAD, {
      method: "POST",
      headers: { "Authorization": `Bearer ${access}` },
      body,
      signal: aborter.signal,
    });
  } finally {
    clearTimeout(to);
  }
}

async function pollStatus(access: string, mediaId: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < STATUS_POLL_TIMEOUT_MS) {
    const url = `${X_MEDIA_UPLOAD}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`;
    const aborter = new AbortController();
    const to = setTimeout(() => aborter.abort(), FETCH_TIMEOUT_MS);
    let r: Response;
    try {
      r = await fetch(url, {
        headers: { "Authorization": `Bearer ${access}` },
        signal: aborter.signal,
      });
    } finally {
      clearTimeout(to);
    }
    const txt = await r.text();
    if (!r.ok) throw new XMediaError(r.status, txt.slice(0, 500), `media_status_${r.status}`);
    const j = JSON.parse(txt) as {
      processing_info?: { state?: string; check_after_secs?: number; error?: { message?: string } };
    };
    const pi = j.processing_info;
    if (!pi) return;
    if (pi.state === "succeeded") return;
    if (pi.state === "failed") {
      throw new XMediaError(500, JSON.stringify(pi), `media_processing_failed: ${pi.error?.message ?? "unknown"}`);
    }
    const wait = (pi.check_after_secs ?? 2) * 1000;
    await new Promise((r2) => setTimeout(r2, Math.min(wait, STATUS_POLL_INTERVAL_MS * 2)));
  }
  throw new XMediaError(504, "", "media_processing_timeout");
}

async function uploadImageSingleShot(
  access: string,
  bytes: Uint8Array,
  mime: string,
): Promise<string> {
  if (bytes.byteLength > IMAGE_MAX_BYTES) {
    throw new XMediaError(413, "", `image_too_large: ${bytes.byteLength}`);
  }
  const fd = new FormData();
  fd.set("media_category", categoryFor(mime));
  fd.set("media", new Blob([bytes], { type: mime }));
  const r = await authedForm(access, fd);
  const txt = await r.text();
  if (!r.ok) throw new XMediaError(r.status, txt.slice(0, 500), `media_upload_${r.status}`);
  const j = JSON.parse(txt) as { data?: { id?: string } };
  const id = j.data?.id;
  if (!id) throw new XMediaError(500, txt, "media_no_id");
  return id;
}

async function uploadChunked(
  access: string,
  bytes: Uint8Array,
  mime: string,
): Promise<string> {
  if (bytes.byteLength > VIDEO_MAX_BYTES) {
    throw new XMediaError(413, "", `video_too_large: ${bytes.byteLength}`);
  }
  // INIT
  const initParams = new URLSearchParams({
    command: "INIT",
    total_bytes: String(bytes.byteLength),
    media_type: mime,
    media_category: categoryFor(mime),
  });
  const initR = await authedForm(access, initParams);
  const initTxt = await initR.text();
  if (!initR.ok) {
    throw new XMediaError(initR.status, initTxt.slice(0, 500), `media_init_${initR.status}`);
  }
  const initJ = JSON.parse(initTxt) as { data?: { id?: string } };
  const mediaId = initJ.data?.id;
  if (!mediaId) throw new XMediaError(500, initTxt, "media_init_no_id");

  // APPEND in chunks
  let segment = 0;
  for (let off = 0; off < bytes.byteLength; off += APPEND_CHUNK_BYTES) {
    const slice = bytes.slice(off, Math.min(off + APPEND_CHUNK_BYTES, bytes.byteLength));
    const fd = new FormData();
    fd.set("command", "APPEND");
    fd.set("media_id", mediaId);
    fd.set("segment_index", String(segment));
    fd.set("media", new Blob([slice], { type: mime }));
    const ar = await authedForm(access, fd);
    if (!ar.ok) {
      const at = await ar.text();
      throw new XMediaError(ar.status, at.slice(0, 500), `media_append_${ar.status}_seg${segment}`);
    }
    segment++;
  }

  // FINALIZE
  const finParams = new URLSearchParams({ command: "FINALIZE", media_id: mediaId });
  const finR = await authedForm(access, finParams);
  const finTxt = await finR.text();
  if (!finR.ok) {
    throw new XMediaError(finR.status, finTxt.slice(0, 500), `media_finalize_${finR.status}`);
  }
  const finJ = JSON.parse(finTxt) as {
    processing_info?: { state?: string };
  };
  if (finJ.processing_info && finJ.processing_info.state !== "succeeded") {
    await pollStatus(access, mediaId);
  }
  return mediaId;
}

export async function uploadMediaRef(
  sb: SupabaseClient,
  access: string,
  ref: MediaRef,
): Promise<MediaUploadResult> {
  const bytes = await downloadFromStorage(sb, ref.storage_path);
  const mime = (ref.mime || "application/octet-stream").toLowerCase();
  const cat = categoryFor(mime);
  const mediaId = cat === "tweet_image"
    ? await uploadImageSingleShot(access, bytes, mime)
    : await uploadChunked(access, bytes, mime);
  if (ref.alt_text && ref.alt_text.trim().length > 0) {
    try {
      await setAltText(access, mediaId, ref.alt_text.trim().slice(0, 1000));
    } catch (e) {
      console.error("[xMedia] alt_text", e);
    }
  }
  return { media_id: mediaId, alt_text: ref.alt_text };
}

async function setAltText(access: string, mediaId: string, alt: string): Promise<void> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(X_MEDIA_METADATA, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${access}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: mediaId, metadata: { alt_text: { text: alt } } }),
      signal: aborter.signal,
    });
    if (!r.ok) {
      const t = await r.text();
      throw new XMediaError(r.status, t.slice(0, 200), `media_metadata_${r.status}`);
    }
  } finally {
    clearTimeout(to);
  }
}
