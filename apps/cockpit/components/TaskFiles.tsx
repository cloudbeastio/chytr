"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import { TbFold } from "@/components/TbFold";

type FileRow = {
  link_id: string;
  link_kind: string;
  file_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  version: number;
  linked_at: string;
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** List + upload attachments for one task (file_links entity_type=task). */
export function TaskFiles({
  taskId,
  domain,
}: {
  taskId: string;
  domain: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        entity_type: "task",
        entity_id: taskId,
        limit: "50",
      });
      const res = await apiGet<{ files: FileRow[] }>(
        `/cockpit/api/files?${params}`,
      );
      setRows(res.files || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  // T#######: drawer Refresh refetches this panel in place.
  useOnDrawerRefresh(() => load());

  async function onPick(fileList: FileList | null) {
    const file = fileList?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("entity_type", "task");
      form.append("entity_id", taskId);
      form.append("domain", domain);
      form.append("link_kind", "attached-to");
      const res = await fetch("/cockpit/api/files", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error || `upload failed (${res.status})`);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function openFile(fileId: string) {
    setError(null);
    try {
      const res = await apiGet<{ url: string }>(
        `/cockpit/api/files/${fileId}/url`,
      );
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <TbFold title="Files" defaultOpen={false}>
      {error ? <div className="error">{error}</div> : null}
      {rows.length === 0 ? (
        <p className="tb-hint">No files attached.</p>
      ) : (
        <div className="tb-links">
          {rows.map((f) => (
            <button
              key={f.link_id || f.file_id}
              type="button"
              className="tb-lrow"
              onClick={() => void openFile(f.file_id)}
            >
              <span
                className="tb-ic"
                style={{
                  background: "var(--accent-dim)",
                  color: "var(--accent)",
                  border: "1px solid var(--accent)",
                }}
              >
                F
              </span>
              <span>
                <span className="tb-lt">
                  {f.link_kind} · v{f.version} · {formatBytes(f.size_bytes)}
                </span>
                <span className="tb-ln">{f.file_name}</span>
              </span>
              <span className="tb-arw">↗</span>
            </button>
          ))}
        </div>
      )}
      <div className="tb-actions" style={{ marginTop: "0.55rem" }}>
        <input
          ref={inputRef}
          type="file"
          hidden
          onChange={(e) => void onPick(e.target.files)}
        />
        <button
          type="button"
          className="tb-btn-s"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? "Uploading…" : "Attach file"}
        </button>
      </div>
    </TbFold>
  );
}
