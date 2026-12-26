"use client";

// Goose chat anywhere (T#######, design §7.1 / §7.4). One provider for the
// whole (cockpit) layout: UI state that survives navigation and reload, the
// Main chat, status polling, settings and Cmd/Ctrl+J. Messages always come
// from the server; only UI state is stored in the browser.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useChat } from "@ai-sdk/react";
import { usePathname } from "next/navigation";
import "@/app/goose-bar.css";
import {
  GOOSE_MAX_TEXT,
  contextKey,
  createGooseTransport,
  fetchSettings,
  fetchStatus,
  fetchStream,
  newClientMsgId,
  rowToUIMessage,
  type GooseAttachment,
  type GooseSendBody,
  type GooseSettings,
  type GooseUIMessage,
} from "@/lib/goose/client";
import type {
  GooseBarForm,
  GooseBarMode,
  GooseContextRef,
  GooseStatusSummary,
  GooseSurface,
} from "@/lib/goose/contracts";
import { invalidateGooseFlags } from "./useGooseFlags";

export type GooseUiState = {
  page: GooseBarMode;
  drawers: Record<string, GooseBarMode>;
  openThreadId: string | null;
  drafts: Record<string, string>;
  historyScope: "record" | "all";
};

type StreamArgs = { scope: "record" | "all"; context: GooseContextRef; q?: string };

export interface GooseCtx {
  enabled: boolean;
  userId: string;
  modeFor(form: GooseBarForm, context: GooseContextRef): GooseBarMode;
  setMode(form: GooseBarForm, context: GooseContextRef, mode: GooseBarMode): void;
  draftFor(key: string): string;
  setDraft(key: string, text: string): void;
  historyScope: "record" | "all";
  setHistoryScope(s: "record" | "all"): void;
  openThreadId: string | null;
  openThread(id: string | null): void;
  messages: GooseUIMessage[];
  chatStatus: "submitted" | "streaming" | "ready" | "error";
  chatError: string | null;
  send(a: {
    text: string;
    context: GooseContextRef;
    surface: GooseSurface;
    attachments?: GooseAttachment[];
    extra_context?: GooseContextRef[];
    client_msg_id?: string;
  }): void;
  stop(): void;
  loadStream(a: StreamArgs): Promise<void>;
  reloadStream(): Promise<void>;
  streamLoading: boolean;
  streamError: string | null;
  summary: GooseStatusSummary | null;
  refreshStatus(): void;
  settings: GooseSettings | null;
  /** Bumps on Cmd/Ctrl+J; the bar that is not inert focuses its input. */
  focusTick: number;
}

const DEFAULT_UI: GooseUiState = {
  page: "composer",
  drawers: {},
  openThreadId: null,
  drafts: {},
  historyScope: "record",
};
const MODES: ReadonlySet<string> = new Set(["composer", "docked", "open", "expanded", "talk"]);
const MAX_KEPT = 50;
const STATUS_POLL_MS = 20_000;
const noop = () => {};
const noopAsync = async () => {};

function disabledCtx(userId: string): GooseCtx {
  return {
    enabled: false,
    userId,
    modeFor: (form) => (form === "page" ? "composer" : "docked"),
    setMode: noop,
    draftFor: () => "",
    setDraft: noop,
    historyScope: "record",
    setHistoryScope: noop,
    openThreadId: null,
    openThread: noop,
    messages: [],
    chatStatus: "ready",
    chatError: null,
    send: noop,
    stop: noop,
    loadStream: noopAsync,
    reloadStream: noopAsync,
    streamLoading: false,
    streamError: null,
    summary: null,
    refreshStatus: noop,
    settings: null,
    focusTick: 0,
  };
}

const Ctx = createContext<GooseCtx | null>(null);

export function useGoose(): GooseCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useGoose requires GooseProvider");
  return ctx;
}

export function useGooseOptional(): GooseCtx | null {
  return useContext(Ctx);
}

const storageKey = (userId: string) => `cockpit.goose.ui.${userId}`;

function lastEntries<T>(rec: Record<string, T>, keep: (v: unknown) => v is T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec).slice(-MAX_KEPT)) if (keep(v)) out[k] = v;
  return out;
}

/** Stored UI state, validated. A stored "talk" never restores: a live call
 * must start from a click, not from a reload. */
function readStored(userId: string): GooseUiState | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Record<keyof GooseUiState, unknown>> | null;
    if (!p || typeof p !== "object") return null;
    const isMode = (v: unknown): v is GooseBarMode => typeof v === "string" && MODES.has(v);
    const isText = (v: unknown): v is string => typeof v === "string";
    const drawers = lastEntries(
      p.drawers && typeof p.drawers === "object" ? (p.drawers as Record<string, GooseBarMode>) : {},
      isMode,
    );
    for (const k of Object.keys(drawers)) if (drawers[k] === "talk") drawers[k] = "docked";
    const page = isMode(p.page) ? p.page : "composer";
    return {
      page: page === "talk" ? "composer" : page,
      drawers,
      openThreadId: typeof p.openThreadId === "string" ? p.openThreadId : null,
      drafts: lastEntries(
        p.drafts && typeof p.drafts === "object" ? (p.drafts as Record<string, string>) : {},
        isText,
      ),
      historyScope: p.historyScope === "all" ? "all" : "record",
    };
  } catch {
    return null;
  }
}

/**
 * Mount inside `EntityDrawerProvider`, outside `AppShell`. With `enabled`
 * false (New UI off) it provides an inert context and does nothing else: no
 * fetch, no listener, no markup. One component for both cases, so flipping
 * New UI never remounts the app under it.
 */
export function GooseProvider({
  userId,
  enabled,
  children,
}: {
  userId: string;
  enabled: boolean;
  children: React.ReactNode;
}) {
  const [ui, setUi] = useState<GooseUiState>(DEFAULT_UI);
  const [hydrated, setHydrated] = useState(false);
  const hadStored = useRef(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [summary, setSummary] = useState<GooseStatusSummary | null>(null);
  const [settings, setSettings] = useState<GooseSettings | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const pathname = usePathname();

  // ---- UI state: load once, save on change ----
  useEffect(() => {
    if (!enabled) return;
    // Applied one frame after mount, so server and first client render agree.
    const frame = requestAnimationFrame(() => {
      const stored = readStored(userId);
      hadStored.current = stored !== null;
      if (stored) setUi(stored);
      setHydrated(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [userId, enabled]);

  useEffect(() => {
    if (!hydrated) return;
    const t = setTimeout(() => {
      try {
        window.localStorage.setItem(storageKey(userId), JSON.stringify(ui));
      } catch {
        // Private mode or a full quota: the state just does not persist.
      }
    }, 300);
    return () => clearTimeout(t);
  }, [ui, hydrated, userId]);

  const modeFor = useCallback(
    (form: GooseBarForm, context: GooseContextRef): GooseBarMode =>
      form === "page" ? ui.page : (ui.drawers[contextKey(context)] ?? "docked"),
    [ui.page, ui.drawers],
  );

  const setMode = useCallback(
    (form: GooseBarForm, context: GooseContextRef, mode: GooseBarMode) => {
      setUi((prev) => {
        if (form === "page") return prev.page === mode ? prev : { ...prev, page: mode };
        const key = contextKey(context);
        if ((prev.drawers[key] ?? "docked") === mode) return prev;
        const drawers = { ...prev.drawers };
        delete drawers[key]; // re-insert last so the newest 50 are the ones kept
        drawers[key] = mode;
        return { ...prev, drawers };
      });
    },
    [],
  );

  const draftsRef = useRef(ui.drafts);
  useEffect(() => {
    draftsRef.current = ui.drafts;
  }, [ui.drafts]);
  const draftFor = useCallback((key: string) => draftsRef.current[key] ?? "", []);
  const setDraft = useCallback((key: string, text: string) => {
    setUi((prev) => {
      if ((prev.drafts[key] ?? "") === text) return prev;
      const drafts = { ...prev.drafts };
      delete drafts[key];
      if (text) drafts[key] = text;
      return { ...prev, drafts };
    });
  }, []);

  const setHistoryScope = useCallback((s: "record" | "all") => {
    setUi((prev) => (prev.historyScope === s ? prev : { ...prev, historyScope: s }));
  }, []);

  const openThread = useCallback((id: string | null) => {
    setUi((prev) => (prev.openThreadId === id ? prev : { ...prev, openThreadId: id }));
  }, []);

  // ---- status ----
  const refreshStatus = useCallback(() => {
    invalidateGooseFlags();
    fetchStatus()
      .then((r) => setSummary(r.summary))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!enabled) return;
    refreshStatus();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") refreshStatus();
    }, STATUS_POLL_MS);
    window.addEventListener("focus", refreshStatus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", refreshStatus);
    };
  }, [refreshStatus, enabled]);

  // ---- settings ----
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchSettings()
      .then((s) => {
        if (cancelled) return;
        setSettings(s);
        if (!hadStored.current && s.user?.page_bar_default === "docked") {
          setUi((prev) => (prev.page === "composer" ? { ...prev, page: "docked" } : prev));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // ---- Main chat ----
  const transport = useMemo(() => createGooseTransport(), []);
  const reloadRef = useRef<() => Promise<void>>(noopAsync);
  const chat = useChat<GooseUIMessage>({
    id: `goose-main-${userId}`,
    transport,
    onFinish: () => {
      // Swap the streamed turn for the stored rows (real ids, so a message
      // can be spun off), then refresh counts.
      void reloadRef.current();
      refreshStatus();
    },
    onError: (e) => setChatError(e.message || "Goose could not answer"),
  });
  const { messages, status: chatStatus, sendMessage, setMessages, stop: chatStop } = chat;
  const statusRef = useRef(chatStatus);
  useEffect(() => {
    statusRef.current = chatStatus;
  }, [chatStatus]);

  const lastStream = useRef<StreamArgs | null>(null);
  const streamSeq = useRef(0);

  const loadStream = useCallback(
    async (a: StreamArgs) => {
      lastStream.current = a;
      const seq = (streamSeq.current += 1);
      setStreamLoading(true);
      setStreamError(null);
      try {
        const res = await fetchStream({
          scope: a.scope,
          context: a.scope === "record" ? a.context : undefined,
          q: a.q,
        });
        if (seq !== streamSeq.current) return;
        // A turn in flight owns the list; its onFinish reloads.
        if (statusRef.current !== "submitted" && statusRef.current !== "streaming") {
          setMessages(res.messages.map(rowToUIMessage));
        }
      } catch (e) {
        if (seq === streamSeq.current) {
          setStreamError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (seq === streamSeq.current) setStreamLoading(false);
      }
    },
    [setMessages],
  );

  const reloadStream = useCallback(async () => {
    if (lastStream.current) await loadStream(lastStream.current);
  }, [loadStream]);
  useEffect(() => {
    reloadRef.current = reloadStream;
  }, [reloadStream]);

  const send = useCallback<GooseCtx["send"]>(
    (a) => {
      const text = a.text.trim();
      if (!text) return;
      if (statusRef.current === "submitted" || statusRef.current === "streaming") return;
      if (text.length > GOOSE_MAX_TEXT) {
        setChatError(`Message is too long (${GOOSE_MAX_TEXT} characters max)`);
        return;
      }
      setChatError(null);
      const body: GooseSendBody = {
        client_msg_id: a.client_msg_id ?? newClientMsgId(),
        context: a.context,
        surface: a.surface,
        extra_context: a.extra_context?.length ? a.extra_context : undefined,
        attachments: a.attachments?.length ? a.attachments : undefined,
      };
      void sendMessage({ text }, { body });
    },
    [sendMessage],
  );

  const stop = useCallback(() => {
    void chatStop();
  }, [chatStop]);

  // ---- Cmd/Ctrl+J ----
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setFocusTick((t) => t + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);

  // ---- ?goose=open | ?goose=thread:<id> ----
  useEffect(() => {
    if (!hydrated) return;
    const v = new URLSearchParams(window.location.search).get("goose");
    if (!v) return;
    const frame = requestAnimationFrame(() => {
      if (v === "open") {
        setUi((prev) => (prev.page === "expanded" ? prev : { ...prev, page: "open" }));
      } else if (v.startsWith("thread:") && v.length > 7) {
        setUi((prev) => ({
          ...prev,
          openThreadId: v.slice(7),
          page: prev.page === "expanded" ? prev.page : "open",
        }));
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname, hydrated]);

  const disabled = useMemo(() => disabledCtx(userId), [userId]);
  const value = useMemo<GooseCtx>(
    () => ({
      enabled: true,
      userId,
      modeFor,
      setMode,
      draftFor,
      setDraft,
      historyScope: ui.historyScope,
      setHistoryScope,
      openThreadId: ui.openThreadId,
      openThread,
      messages,
      chatStatus,
      chatError,
      send,
      stop,
      loadStream,
      reloadStream,
      streamLoading,
      streamError,
      summary,
      refreshStatus,
      settings,
      focusTick,
    }),
    [
      userId,
      modeFor,
      setMode,
      draftFor,
      setDraft,
      ui.historyScope,
      setHistoryScope,
      ui.openThreadId,
      openThread,
      messages,
      chatStatus,
      chatError,
      send,
      stop,
      loadStream,
      reloadStream,
      streamLoading,
      streamError,
      summary,
      refreshStatus,
      settings,
      focusTick,
    ],
  );

  return <Ctx.Provider value={enabled ? value : disabled}>{children}</Ctx.Provider>;
}
