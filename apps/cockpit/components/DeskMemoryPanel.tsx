"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiRequestError, apiGet, apiSend } from "@/lib/api/client";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";

const SCRATCHPAD_MAX_BYTES = 16 * 1024;

type MemoryRow = {
  id: string;
  body: string;
  pinned: boolean;
  created_at: string;
  archived_at: string | null;
  author_runtime_id: string | null;
};

type DeskContext = {
  ok?: boolean;
  error?: string;
  scratchpad?: string | null;
  scratchpad_updated_at?: string | null;
  updated_at?: string | null;
  memory?: MemoryRow[];
};

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

const NO_ACCESS =
  "No access. Scratch and memory are for admins and the desk owner.";

const NO_ACCESS_CODES = new Set(["not_found", "auth_required", "actor_mismatch"]);

function isNoAccess(error: unknown): boolean {
  if (error instanceof ApiRequestError) {
    if (error.status === 401 || error.status === 403 || error.status === 404) return true;
    if (NO_ACCESS_CODES.has(error.message)) return true;
  }
  if (typeof error === "string" && NO_ACCESS_CODES.has(error)) return true;
  return false;
}

function DeskAccessDenied() {
  return (
    <p className="task-desc related-list-empty" data-desk-access="denied">
      {NO_ACCESS}
    </p>
  );
}

/**
 * Scratch pad and desk memory inside the project entity drawer.
 * Desk isolation is a convention, not a security boundary.
 */
export function DeskScratchPanel({ projectId }: { projectId: string }) {
  const [text, setText] = useState("");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    setDenied(false);
    try {
      const data = await apiGet<DeskContext>(
        `/cockpit/api/projects/${projectId}/desk`,
      );
      if (data.ok === false) {
        if (isNoAccess(data.error)) {
          setDenied(true);
          return;
        }
        setError(data.error || "unavailable");
        return;
      }
      setText(data.scratchpad ?? "");
      setUpdatedAt(data.scratchpad_updated_at ?? null);
    } catch (e) {
      if (isNoAccess(e)) {
        setDenied(true);
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: drawer Refresh refetches in place (no loading flash, tab kept).
  useOnDrawerRefresh(() => load(true));

  async function save() {
    if (byteLength(text) > SCRATCHPAD_MAX_BYTES) {
      setError("too_large");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const data = await apiSend<DeskContext>(
        `/cockpit/api/projects/${projectId}/desk`,
        "POST",
        {
          action: "scratchpad",
          text,
          expected_updated_at: updatedAt,
        },
      );
      if (data.ok === false) {
        if (isNoAccess(data.error)) {
          setDenied(true);
          return;
        }
        setError(data.error || "save_failed");
        if (data.error === "conflict") await load();
        return;
      }
      setText(data.scratchpad ?? "");
      setUpdatedAt(data.scratchpad_updated_at ?? data.updated_at ?? null);
    } catch (e) {
      if (isNoAccess(e)) {
        setDenied(true);
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      if (msg === "conflict") await load();
    } finally {
      setSaving(false);
    }
  }

  const bytes = byteLength(text);
  const over = bytes > SCRATCHPAD_MAX_BYTES;

  if (loading) return <p className="task-desc">Loading scratch pad…</p>;
  if (denied) return <DeskAccessDenied />;

  return (
    <div className="form">
      <p className="task-desc">
        One note for this desk, overwritten in place. Desk isolation is a
        convention, not a security boundary.
      </p>
      {text.length === 0 ? (
        <p className="task-desc related-list-empty">Nothing on the scratch pad yet.</p>
      ) : null}
      {error ? <div className="error">{error}</div> : null}
      <textarea
        rows={8}
        value={text}
        aria-label="Desk scratch pad"
        onChange={(e) => setText(e.target.value)}
      />
      <p className="task-desc">
        {bytes} / {SCRATCHPAD_MAX_BYTES} bytes
      </p>
      <button
        type="button"
        className="btn btn-primary"
        disabled={saving || over}
        onClick={() => void save()}
      >
        {saving ? "Saving…" : "Save scratch pad"}
      </button>
    </div>
  );
}

export function DeskMemoryListPanel({ projectId }: { projectId: string }) {
  const [rows, setRows] = useState<MemoryRow[]>([]);
  const [body, setBody] = useState("");
  const [includeAll, setIncludeAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    setDenied(false);
    try {
      const q = includeAll ? "?include_all=1" : "";
      const data = await apiGet<DeskContext>(
        `/cockpit/api/projects/${projectId}/desk${q}`,
      );
      if (data.ok === false) {
        if (isNoAccess(data.error)) {
          setDenied(true);
          setRows([]);
          return;
        }
        setError(data.error || "unavailable");
        setRows([]);
        return;
      }
      setRows(Array.isArray(data.memory) ? data.memory : []);
    } catch (e) {
      if (isNoAccess(e)) {
        setDenied(true);
        setRows([]);
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId, includeAll]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: drawer Refresh refetches in place (no loading flash, tab kept).
  useOnDrawerRefresh(() => load(true));

  async function append() {
    const text = body.trim();
    if (!text) return;
    setSaving(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/projects/${projectId}/desk`, "POST", {
        action: "append",
        body: text,
      });
      setBody("");
      await load();
    } catch (e) {
      if (isNoAccess(e)) {
        setDenied(true);
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function pin(row: MemoryRow, pinned: boolean) {
    setError(null);
    try {
      await apiSend(`/cockpit/api/projects/${projectId}/desk`, "POST", {
        action: "pin",
        memory_id: row.id,
        pinned,
      });
      await load();
    } catch (e) {
      if (isNoAccess(e)) {
        setDenied(true);
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  if (loading) return <p className="task-desc">Loading memory…</p>;
  if (denied) return <DeskAccessDenied />;

  return (
    <div className="form">
      <p className="task-desc">
        Pinned notes stay. Other notes from the last 30 days show here. Older
        notes are archived, not deleted. Desk isolation is a convention, not a
        security boundary.
      </p>
      {error ? <div className="error">{error}</div> : null}
      <label className="task-desc">
        <input
          type="checkbox"
          checked={includeAll}
          onChange={(e) => setIncludeAll(e.target.checked)}
        />{" "}
        Show archived
      </label>
      {rows.length ? (
        <ul className="drawer-activity">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="when">
                {row.created_at
                  ? new Date(row.created_at).toLocaleDateString()
                  : "—"}
              </span>
              <span className="atype">
                {row.pinned ? "pinned" : row.archived_at ? "archived" : "note"}
              </span>
              <span className="asummary">{row.body}</span>
              <button
                type="button"
                className="btn"
                onClick={() => void pin(row, !row.pinned)}
              >
                {row.pinned ? "Unpin" : "Pin"}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="task-desc related-list-empty">No desk memory yet.</p>
      )}
      <textarea
        rows={3}
        value={body}
        aria-label="Desk memory"
        placeholder="Add a note"
        onChange={(e) => setBody(e.target.value)}
      />
      <button
        type="button"
        className="btn btn-primary"
        disabled={saving || !body.trim()}
        onClick={() => void append()}
      >
        {saving ? "Adding…" : "Add memory"}
      </button>
    </div>
  );
}
