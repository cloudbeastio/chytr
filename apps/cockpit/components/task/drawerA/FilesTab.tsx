"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/task/drawerA/icons";
import type { DrawerFileRow } from "@/components/task/drawerA/useTaskDrawerSources";
import { evidenceFiles, ptStamp, type TlEvidence } from "@/lib/task/drawerTimeline";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Files — task attachments (file_links attached-to) plus execution evidence
 * (task_links file / design_doc) in one list, each listed once. Open = signed
 * URL; Attach = the existing upload path (POST /cockpit/api/files →
 * reserve → PUT → commit → file_link entity_type=task, attached-to).
 */
export function FilesTab({
  taskId,
  domain,
  files,
  evidence,
  error,
  onOpenFile,
  onUploaded,
}: {
  taskId: string;
  domain: string;
  files: DrawerFileRow[];
  evidence: TlEvidence[];
  error: string | null;
  onOpenFile: (fileId: string) => void;
  onUploaded: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // One row per file: the same file linked twice (T#######) shows once.
  const seen = new Set<string>();
  const attached = files.filter((f) => {
    if (seen.has(f.file_id)) return false;
    seen.add(f.file_id);
    return true;
  });
  const extra = evidenceFiles(evidence, seen);

  async function onPick(list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    setBusy(true);
    setUploadError(null);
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
      if (!res.ok || json.ok === false) throw new Error(json.error || `upload failed (${res.status})`);
      onUploaded();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="tda-pane" data-testid="tda-files">
      <div className="tda-apart">
        <h2>Task files</h2>
        <input ref={inputRef} type="file" hidden onChange={(e) => void onPick(e.target.files)} />
        <button type="button" className="tda-btn" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Icon name="plus" size={14} /> {busy ? "Uploading…" : "Attach file"}
        </button>
      </div>
      {error ? <p className="tda-error">{error}</p> : null}
      {uploadError ? <p className="tda-error">{uploadError}</p> : null}
      {attached.length === 0 && extra.length === 0 && !error ? (
        <p className="tda-hint">No files attached.</p>
      ) : null}
      {attached.map((f) => (
        <button type="button" className="tda-resource" key={f.file_id} onClick={() => onOpenFile(f.file_id)}>
          <Icon name="file" size={19} />
          <span>
            <b>{f.file_name}</b>
            <small>
              {formatBytes(f.size_bytes)} · v{f.version} · {f.link_kind} · {ptStamp(f.linked_at)} PT
            </small>
          </span>
          <span className="tda-link tda-line">
            View <Icon name="arrow" size={14} />
          </span>
        </button>
      ))}
      {extra.map((e) =>
        e.isUrl ? (
          <a className="tda-resource" key={e.id} href={e.id} target="_blank" rel="noreferrer">
            <Icon name="file" size={19} />
            <span>
              <b>{e.id.replace(/^https?:\/\//, "")}</b>
              <small>Evidence · {e.linkType === "design_doc" ? "design doc" : "file"}</small>
            </span>
            <span className="tda-link tda-line">
              View <Icon name="arrow" size={14} />
            </span>
          </a>
        ) : (
          <button type="button" className="tda-resource" key={e.id} onClick={() => onOpenFile(e.id)}>
            <Icon name="file" size={19} />
            <span>
              <b className="tda-mono">{e.id}</b>
              <small>Evidence · {e.linkType === "design_doc" ? "design doc" : "file"}</small>
            </span>
            <span className="tda-link tda-line">
              View <Icon name="arrow" size={14} />
            </span>
          </button>
        ),
      )}
    </div>
  );
}
