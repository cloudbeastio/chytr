"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type { TaskMessage } from "@/lib/cbmain";
import type { MainChatTurn } from "@/lib/goose/mainChat";
import { clearTaskChat } from "@/lib/task/pendingChat";
import { parseTaskSource, type TaskSource, type TlActivity, type TlThread } from "@/lib/task/drawerTimeline";

export type DrawerFileRow = {
  link_id: string;
  link_kind: string;
  file_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  version: number;
  linked_at: string;
};

type SourceState<T> = { rows: T[]; error: string | null; loading: boolean };

const EMPTY = { rows: [], error: null, loading: true };

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * The non-history sources the Concept A drawer merges (T#######): linked
 * activities (email / calendar), work-item messages, the viewer's own Goose
 * threads, and task file attachments. Each source fails on its own — one
 * broken read never blanks the drawer.
 */
export function useTaskDrawerSources(
  taskId: string,
  refreshKey = 0,
  /** The Goose bar's turn status (GooseCtx.chatStatus); "ready" when Goose is off. */
  gooseChatStatus: string = "ready",
) {
  const [activities, setActivities] = useState<SourceState<TlActivity>>(EMPTY);
  const [messages, setMessages] = useState<SourceState<TaskMessage>>(EMPTY);
  const [threads, setThreads] = useState<SourceState<TlThread>>(EMPTY);
  const [files, setFiles] = useState<SourceState<DrawerFileRow>>(EMPTY);
  // T#######: the viewer's Main-thread turns tagged to this task, oldest first.
  // T#######: what the task was created from (null = unknown / not wired).
  const [source, setSource] = useState<{ value: TaskSource | null; error: string | null }>({
    value: null,
    error: null,
  });
  const [mainChat, setMainChat] = useState<{ id: string; messages: MainChatTurn[] } | null>(null);

  const loadMessages = useCallback(async () => {
    try {
      const res = await apiGet<{ messages: TaskMessage[] }>(
        `/cockpit/api/tasks/${encodeURIComponent(taskId)}/messages`,
      );
      setMessages({ rows: res.messages || [], error: null, loading: false });
    } catch (e) {
      setMessages((p) => ({ rows: p.rows, error: msg(e), loading: false }));
    }
  }, [taskId]);

  const loadFiles = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        entity_type: "task",
        entity_id: taskId,
        limit: "50",
      });
      const res = await apiGet<{ files: DrawerFileRow[] }>(`/cockpit/api/files?${params}`);
      setFiles({ rows: res.files || [], error: null, loading: false });
    } catch (e) {
      setFiles((p) => ({ rows: p.rows, error: msg(e), loading: false }));
    }
  }, [taskId]);

  const loadThreads = useCallback(async () => {
    try {
      const res = await apiGet<{
        threads: TlThread[];
        main_chat?: { id: string; messages: MainChatTurn[] } | null;
      }>(`/cockpit/api/tasks/${encodeURIComponent(taskId)}/goose-threads`);
      setThreads({ rows: res.threads || [], error: null, loading: false });
      setMainChat(res.main_chat ?? null);
    } catch (e) {
      setThreads((p) => ({ rows: p.rows, error: msg(e), loading: false }));
    }
  }, [taskId]);

  const loadActivities = useCallback(async () => {
    try {
      const res = await apiGet<{ activities: TlActivity[] }>(
        `/cockpit/api/tasks/${encodeURIComponent(taskId)}/activities`,
      );
      setActivities({ rows: res.activities || [], error: null, loading: false });
    } catch (e) {
      setActivities((p) => ({ rows: p.rows, error: msg(e), loading: false }));
    }
  }, [taskId]);

  const loadSource = useCallback(async () => {
    try {
      const res = await apiGet<{ source: unknown }>(`/cockpit/api/tasks/${encodeURIComponent(taskId)}/source`);
      setSource({ value: parseTaskSource(res.source), error: null });
    } catch (e) {
      setSource((p) => ({ value: p.value, error: msg(e) }));
    }
  }, [taskId]);

  useEffect(() => {
    void loadActivities();
    void loadSource();
    void loadMessages();
    void loadThreads();
    void loadFiles();
  }, [taskId, refreshKey, loadActivities, loadSource, loadMessages, loadThreads, loadFiles]);

  // T#######: the desk drawer's one-shot "open on this Chats entry" intent
  // has been read by the drawer's first render; drop it.
  useEffect(() => {
    clearTaskChat(taskId);
  }, [taskId]);

  // T#######: a question sent from the Goose bar on this task lands on the
  // viewer's Main thread. Re-read the chats when a Goose turn finishes so the
  // "Main chat on this task" entry appears or updates without reopening.
  const prevChatStatus = useRef(gooseChatStatus);
  useEffect(() => {
    const was = prevChatStatus.current;
    prevChatStatus.current = gooseChatStatus;
    const busy = (st: string) => st === "submitted" || st === "streaming";
    if (!busy(was) || busy(gooseChatStatus)) return;
    const t = setTimeout(() => void loadThreads(), 600);
    return () => clearTimeout(t);
  }, [gooseChatStatus, loadThreads]);

  return {
    activities,
    source,
    messages,
    threads,
    files,
    mainChat,
    reloadMessages: loadMessages,
    reloadFiles: loadFiles,
    reloadThreads: loadThreads,
  };
}
