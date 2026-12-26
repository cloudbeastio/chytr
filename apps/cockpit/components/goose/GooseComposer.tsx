"use client";

// The Goose composer (T####### item 2, design §7.1): + on the far left (File,
// Camera, Photo, Record as context), the input, then mic (dictate into the
// input) and a live-voice button that swaps to Send once text is typed.
// Enter sends; Shift+Enter makes a new line.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  GOOSE_MAX_TEXT,
  newClientMsgId,
  searchRecords,
  transcribeAudio,
  uploadAttachment,
  type GooseAttachment,
  type GooseRecordHit,
} from "@/lib/goose/client";
import type { GooseContextRef } from "@/lib/goose/contracts";
import { useGooseOptional } from "./GooseProvider";

export interface GooseComposerProps {
  context: GooseContextRef;
  draftKey: string;
  placeholder: string;
  busy: boolean;
  /** Above 0 = a pending request to focus the input (also on mount). */
  focusTick?: number;
  /** Called once the request is served, so the owner can clear it. */
  onFocusDone?(): void;
  voiceEnabled: boolean;
  /** Default true; false hides the + menu. */
  allowAttach?: boolean;
  onSend(a: {
    text: string;
    attachments: GooseAttachment[];
    extra_context: GooseContextRef[];
    client_msg_id: string;
  }): void;
  onStop?(): void;
  /** Live voice. The button is hidden when absent. */
  onTalk?(): void;
}

const MAX_ATTACH = 5;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_INPUT_PX = 160;
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

const BarsIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
  </svg>
);

const MicIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

export function GooseComposer(props: GooseComposerProps) {
  // Keyed by draft: switching record or thread swaps the draft, chips and
  // menus together.
  return <ComposerBody key={props.draftKey} {...props} />;
}

function ComposerBody(props: GooseComposerProps) {
  const { context, draftKey, busy, focusTick, onFocusDone, onSend } = props;
  const goose = useGooseOptional();
  const setDraft = goose?.setDraft;

  const [text, setText] = useState(() => goose?.draftFor(draftKey) ?? "");
  const [attachments, setAttachments] = useState<GooseAttachment[]>([]);
  const [extra, setExtra] = useState<GooseContextRef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickQuery, setPickQuery] = useState("");
  const [hits, setHits] = useState<{ q: string; rows: GooseRecordHit[] } | null>(null);
  const [uploading, setUploading] = useState(0);
  const [micReady, setMicReady] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const photoRef = useRef<HTMLInputElement | null>(null);
  const pendingId = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const aliveRef = useRef(true);

  const nextId = () => {
    if (!pendingId.current) pendingId.current = newClientMsgId();
    return pendingId.current;
  };

  function change(next: string) {
    setText(next);
    setDraft?.(draftKey, next);
  }

  // Grow with the text, up to a cap.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_PX)}px`;
  }, [text]);

  useEffect(() => {
    if (!focusTick || focusTick <= 0) return;
    inputRef.current?.focus();
    onFocusDone?.();
  }, [focusTick, onFocusDone]);

  // Dictation needs MediaRecorder; checked after mount so server and client
  // render the same first frame.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setMicReady(
        typeof navigator !== "undefined" &&
          Boolean(navigator.mediaDevices?.getUserMedia) &&
          typeof MediaRecorder !== "undefined",
      );
    });
    aliveRef.current = true;
    return () => {
      cancelAnimationFrame(frame);
      aliveRef.current = false;
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  // Menu and record picker close on Escape and on a press outside.
  useEffect(() => {
    if (!menuOpen && !picking) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setPicking(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen, picking]);

  // Record search, debounced; a stale answer is ignored.
  useEffect(() => {
    const q = pickQuery.trim();
    if (!picking || q.length < 2) return;
    let cancelled = false;
    const t = setTimeout(() => {
      searchRecords(q)
        .then((rows) => {
          if (!cancelled) setHits({ q, rows });
        })
        .catch(() => {
          if (!cancelled) setHits({ q, rows: [] });
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [picking, pickQuery]);

  async function addFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    setError(null);
    let room = MAX_ATTACH - attachments.length;
    for (const file of files) {
      if (room <= 0) {
        setError(`Up to ${MAX_ATTACH} attachments per message`);
        break;
      }
      if (file.size > MAX_BYTES) {
        setError(`${file.name} is over 20 MB`);
        continue;
      }
      room -= 1;
      setUploading((n) => n + 1);
      try {
        const a = await uploadAttachment(file, context, nextId());
        if (aliveRef.current) setAttachments((prev) => [...prev, a].slice(0, MAX_ATTACH));
      } catch (e) {
        if (aliveRef.current) {
          setError(
            context.kind === "route"
              ? "Open a record to attach"
              : e instanceof Error
                ? e.message
                : String(e),
          );
        }
      } finally {
        if (aliveRef.current) setUploading((n) => n - 1);
      }
    }
  }

  function pickInput(ref: React.RefObject<HTMLInputElement | null>) {
    setMenuOpen(false);
    ref.current?.click();
  }

  function addRecord(hit: GooseRecordHit) {
    setExtra((prev) => {
      if (prev.length >= MAX_ATTACH) return prev;
      if (prev.some((c) => c.kind === "record" && c.table === hit.table && c.id === hit.id)) {
        return prev;
      }
      return [...prev, { kind: "record", table: hit.table, id: hit.id, label: hit.label }];
    });
    setPicking(false);
    setPickQuery("");
    inputRef.current?.focus();
  }

  function send() {
    const trimmed = text.trim();
    if (busy || uploading > 0) return;
    if (!trimmed) return; // the chat route needs text, attachments ride along
    onSend({ text: trimmed, attachments, extra_context: extra, client_msg_id: nextId() });
    pendingId.current = null;
    setText("");
    setDraft?.(draftKey, "");
    setAttachments([]);
    setExtra([]);
    setError(null);
  }

  async function toggleDictate() {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!aliveRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType =
        typeof MediaRecorder.isTypeSupported === "function"
          ? MIME_CANDIDATES.find((c) => MediaRecorder.isTypeSupported(c))
          : undefined;
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        chunksRef.current = [];
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        if (!blob.size) return;
        setTranscribing(true);
        transcribeAudio(blob)
          .then((heard) => {
            if (!aliveRef.current || !heard) return;
            const el = inputRef.current;
            const current = el ? el.value : "";
            const next = `${current}${current && !/\s$/.test(current) ? " " : ""}${heard}`.slice(
              0,
              GOOSE_MAX_TEXT,
            );
            change(next);
            el?.focus();
          })
          .catch((e: unknown) => {
            if (aliveRef.current) setError(e instanceof Error ? e.message : String(e));
          })
          .finally(() => {
            if (aliveRef.current) setTranscribing(false);
          });
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Microphone access was blocked"
          : e instanceof Error
            ? e.message
            : String(e),
      );
    }
  }

  const hasText = text.trim() !== "";
  const hasChips = attachments.length > 0 || extra.length > 0 || uploading > 0 || error !== null;
  const q = pickQuery.trim();
  const rows = hits && hits.q === q ? hits.rows : null;

  return (
    <div className="goose-bar-composer" ref={rootRef}>
      {hasChips ? (
        <div className="goose-bar-chips">
          {attachments.map((a) => (
            <span key={a.file_id} className="goose-bar-chip">
              {a.name}
              <button
                type="button"
                aria-label={`Remove ${a.name}`}
                onClick={() => setAttachments((prev) => prev.filter((x) => x.file_id !== a.file_id))}
              >
                ×
              </button>
            </span>
          ))}
          {extra.map((c) =>
            c.kind === "record" ? (
              <span key={`${c.table}:${c.id}`} className="goose-bar-chip">
                {c.label ?? c.table}
                <button
                  type="button"
                  aria-label={`Remove ${c.label ?? c.table}`}
                  onClick={() => setExtra((prev) => prev.filter((x) => x !== c))}
                >
                  ×
                </button>
              </span>
            ) : null,
          )}
          {uploading > 0 ? <span className="goose-bar-chip">Uploading…</span> : null}
          {error ? (
            <span className="goose-bar-error" role="alert">
              {error}
            </span>
          ) : null}
        </div>
      ) : null}

      {props.allowAttach === false ? null : (
        <>
          <button
            type="button"
            className="goose-bar-plus"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Add: file, camera, photo or record"
            title="Attach a file or pick a record"
            onClick={() => {
              setPicking(false);
              setMenuOpen((o) => !o);
            }}
          >
            +
          </button>
          {menuOpen ? (
            <div
              role="menu"
              aria-label="Add"
              className="goose-bar-menu"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setMenuOpen(false);
                }
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="goose-bar-menu-item"
                onClick={() => pickInput(fileRef)}
              >
                File
              </button>
              <button
                type="button"
                role="menuitem"
                className="goose-bar-menu-item"
                onClick={() => pickInput(cameraRef)}
              >
                Camera
              </button>
              <button
                type="button"
                role="menuitem"
                className="goose-bar-menu-item"
                onClick={() => pickInput(photoRef)}
              >
                Photo
              </button>
              <button
                type="button"
                role="menuitem"
                className="goose-bar-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setPicking(true);
                }}
              >
                Record as context
              </button>
            </div>
          ) : null}
          {picking ? (
            <div
              className="goose-bar-record-pick"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setPicking(false);
                }
              }}
            >
              <input
                type="search"
                autoFocus
                className="goose-sheet-search"
                placeholder="Search records…"
                aria-label="Search records to add as context"
                value={pickQuery}
                onChange={(e) => setPickQuery(e.target.value)}
              />
              {q.length < 2 ? (
                <div className="goose-msg-note">Type at least 2 characters.</div>
              ) : rows === null ? (
                <div className="goose-msg-note">Searching…</div>
              ) : rows.length === 0 ? (
                <div className="goose-msg-note">No records found.</div>
              ) : (
                rows.map((hit) => (
                  <button
                    key={`${hit.table}:${hit.id}`}
                    type="button"
                    className="goose-bar-menu-item"
                    onClick={() => addRecord(hit)}
                  >
                    <span>{hit.label}</span>
                    <span className="goose-msg-snippet">{hit.secondary ?? hit.table}</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={photoRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </>
      )}

      <textarea
        ref={inputRef}
        className="goose-bar-input"
        rows={1}
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        maxLength={GOOSE_MAX_TEXT}
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />

      {micReady ? (
        <button
          type="button"
          className={`goose-bar-mic${recording ? " is-recording" : ""}`}
          aria-label={recording ? "Stop dictating" : "Dictate"}
          aria-pressed={recording}
          title={recording ? "Stop dictating" : "Dictate into the box"}
          disabled={transcribing}
          onClick={() => void toggleDictate()}
        >
          <MicIcon />
        </button>
      ) : null}

      {busy && props.onStop ? (
        <button type="button" className="goose-bar-send" aria-label="Stop" onClick={props.onStop}>
          ■
        </button>
      ) : hasText || !props.onTalk || !props.voiceEnabled ? (
        <button
          type="button"
          className="goose-bar-send"
          aria-label="Send"
          disabled={!hasText || busy || uploading > 0}
          onClick={send}
        >
          ↑
        </button>
      ) : (
        <button
          type="button"
          className="goose-bar-voice"
          aria-label="Talk to Goose"
          title="Talk to Goose"
          onClick={props.onTalk}
        >
          <BarsIcon />
        </button>
      )}
    </div>
  );
}
