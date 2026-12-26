"use client";

// One turn in Main or in a thread (T#######, design §7.1): text with [n]
// citations and a source list, show lists, proposal / result cards, pending
// memory, the model-failure fallback, status and spin-off notices, and the
// message menu (Spin off thread, Copy).

import { useState, type ReactNode } from "react";
import { canOpenEntityTable, useEntityDrawerOptional } from "@/components/EntityDrawer";
import {
  contextLabel,
  decideMemory,
  messageText,
  type GooseUIMessage,
} from "@/lib/goose/client";
import type {
  GooseCitation,
  GooseDataParts,
  GooseMemoryPart,
  GooseProposalCard,
  GooseShowPayload,
  GooseThreadRef,
} from "@/lib/goose/contracts";
import { ProposalCard } from "./ProposalCard";
import { ResultCard } from "./ResultCard";
import { ShowList } from "./ShowList";

export interface GooseMessageProps {
  message: GooseUIMessage;
  streaming?: boolean;
  /** Present only where a spin-off is allowed (Main). */
  onSpinOff?(messageId: string): Promise<void> | void;
  onOpenThread(threadId: string): void;
}

type Collected = {
  citations: GooseCitation[];
  shows: GooseShowPayload[];
  proposals: GooseProposalCard[];
  threads: GooseThreadRef[];
  memories: GooseMemoryPart[];
  fallback: GooseDataParts["fallback"] | null;
};

function collect(message: GooseUIMessage): Collected {
  const out: Collected = {
    citations: [],
    shows: [],
    proposals: [],
    threads: [],
    memories: [],
    fallback: null,
  };
  const cited = new Set<number>();
  const proposed = new Map<string, number>();
  for (const part of message.parts) {
    switch (part.type) {
      case "data-citation":
        if (!cited.has(part.data.n)) {
          cited.add(part.data.n);
          out.citations.push(part.data);
        }
        break;
      case "data-show":
        out.shows.push(part.data);
        break;
      case "data-proposal": {
        // A later part for the same proposal replaces the earlier one.
        const at = proposed.get(part.data.proposal_id);
        if (at === undefined) {
          proposed.set(part.data.proposal_id, out.proposals.length);
          out.proposals.push(part.data);
        } else {
          out.proposals[at] = part.data;
        }
        break;
      }
      case "data-thread":
        out.threads.push(part.data);
        break;
      case "data-memory":
        out.memories.push(part.data);
        break;
      case "data-fallback":
        if (!out.fallback) out.fallback = part.data;
        break;
      default:
        break;
    }
  }
  out.citations.sort((a, b) => a.n - b.n);
  return out;
}

function formatTime(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Text with every `[n]` that has a source turned into a button. */
function withCitations(
  text: string,
  byN: Map<number, GooseCitation>,
  open: (c: GooseCitation) => void,
): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[(\d+)\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const c = byN.get(Number(m[1]));
    if (!c) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <button
        key={`c${m.index}`}
        type="button"
        className="goose-msg-cite"
        title={c.label}
        aria-label={`Source ${c.n}: ${c.label}`}
        onClick={() => open(c)}
      >
        [{c.n}]
      </button>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function MemoryConfirm(props: { memory: GooseMemoryPart }) {
  const { memory } = props;
  const [status, setStatus] = useState<"pending" | "kept" | "discarded">(memory.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(keep: boolean) {
    setBusy(true);
    setError(null);
    try {
      await decideMemory(memory.memory_id, keep, memory.domain);
      setStatus(keep ? "kept" : "discarded");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (status === "kept") return <div className="goose-msg-note">Remembered: {memory.content}</div>;
  if (status === "discarded") return <div className="goose-msg-note">Discarded.</div>;
  return (
    <div className="goose-card goose-card-memory">
      <div className="goose-card-kicker">
        Remember this? <span className="goose-chip">{memory.domain}</span>
      </div>
      <div className="goose-card-body">{memory.content}</div>
      <div className="goose-card-actions">
        <button
          type="button"
          className="goose-btn goose-btn-primary"
          disabled={busy}
          onClick={() => void decide(true)}
        >
          Keep
        </button>
        <button type="button" className="goose-btn" disabled={busy} onClick={() => void decide(false)}>
          Discard
        </button>
      </div>
      {error ? (
        <div className="goose-bar-error" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

function MessageActions(props: { text: string; onSpinOff?: () => Promise<void> | void }) {
  const [spinning, setSpinning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function spin() {
    if (!props.onSpinOff) return;
    setSpinning(true);
    setError(null);
    try {
      await props.onSpinOff();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSpinning(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy");
    }
  }

  return (
    <>
      <div className="goose-msg-actions">
        {props.onSpinOff ? (
          <button type="button" disabled={spinning} onClick={() => void spin()}>
            {spinning ? "Spinning off…" : "⑂ Spin off thread"}
          </button>
        ) : null}
        {props.text ? (
          <button type="button" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="goose-bar-error" role="alert">
          {error}
        </div>
      ) : null}
    </>
  );
}

export function GooseMessage(props: GooseMessageProps) {
  const { message, streaming } = props;
  const drawer = useEntityDrawerOptional();
  const meta = message.metadata ?? {};
  const kind = meta.kind;
  const text = messageText(message);
  const c = collect(message);

  const openRecord = (table: string, id: string) => {
    if (drawer && canOpenEntityTable(table)) drawer.openEntity(table, id);
  };
  const byN = new Map(c.citations.map((x) => [x.n, x] as const));
  const time = formatTime(meta.created_at);
  // "Spin off a thread" is on any message, the person's own included. It
  // needs the stored row id, so a turn still streaming waits for the reload.
  const canSpin = Boolean(props.onSpinOff) && meta.persisted === true && !streaming;
  const spinOff = canSpin ? () => props.onSpinOff?.(message.id) : undefined;

  const metaLine = time ? (
    <div className="goose-msg-meta">
      {time}
      {meta.context ? ` · from ${contextLabel(meta.context)}` : ""}
    </div>
  ) : null;

  const rootClass = `goose-msg goose-msg-${message.role}${kind ? ` goose-msg-kind-${kind}` : ""}`;

  if (message.role === "user") {
    return (
      <div className={rootClass} data-message-id={message.id}>
        {metaLine}
        <div className="goose-msg-bubble">{text}</div>
        <MessageActions text={text} onSpinOff={spinOff} />
      </div>
    );
  }

  const openThreadButton = (t: GooseThreadRef | undefined) =>
    t ? (
      <>
        {" "}
        <button type="button" className="goose-msg-link" onClick={() => props.onOpenThread(t.thread_id)}>
          Open thread
        </button>
      </>
    ) : null;

  if (kind === "spin_off") {
    return (
      <div className={rootClass} data-message-id={message.id}>
        <div className="goose-msg-system">
          ⑂ {text || `Spun off “${c.threads[0]?.title ?? "a thread"}” from this message`} · runs while
          you&apos;re away
          {openThreadButton(c.threads[0])}
        </div>
      </div>
    );
  }

  if (kind === "status_change" || kind === "context_copy" || message.role === "system") {
    if (!text) return null;
    return (
      <div className={rootClass} data-message-id={message.id}>
        <div className="goose-msg-system">{text}</div>
      </div>
    );
  }

  const isResult = kind === "result_card";
  const resultThread: GooseThreadRef | null =
    c.threads[0] ??
    (meta.thread_id ? { thread_id: meta.thread_id, title: "", status: "completed" } : null);
  const showFallback = c.fallback !== null || kind === "fallback";
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim() !== "");

  return (
    <div className={rootClass} data-message-id={message.id}>
      {metaLine}
      {isResult ? (
        <ResultCard thread={resultThread} summary={text} onOpenThread={props.onOpenThread} />
      ) : showFallback ? null : paragraphs.length > 0 ? (
        <div className="goose-msg-text">
          {paragraphs.map((p, i) => (
            <p key={i}>{withCitations(p, byN, (x) => openRecord(x.table, x.id))}</p>
          ))}
        </div>
      ) : streaming ? (
        <span className="goose-msg-typing" role="status" aria-label="Goose is thinking">
          …
        </span>
      ) : null}

      {showFallback ? (
        <div className="goose-msg-fallback" role="status">
          <div>
            {c.fallback
              ? `Goose couldn't reach the model (${c.fallback.reason}), so here are matching records and notes.`
              : text || "Goose couldn't reach the model."}
          </div>
          {c.fallback ? (
            c.fallback.results.length > 0 ? (
              <ul>
                {c.fallback.results.map((r) => (
                  <li key={`${r.table}:${r.id}`}>
                    <button
                      type="button"
                      className="goose-msg-source"
                      onClick={() => openRecord(r.table, r.id)}
                    >
                      <span>{r.label}</span>
                      {r.snippet ? <span className="goose-msg-snippet">{r.snippet}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="goose-msg-note">No matching records found.</div>
            )
          ) : null}
        </div>
      ) : null}

      {c.shows.map((s, i) => (
        <ShowList key={i} payload={s} />
      ))}
      {c.proposals.map((p) => (
        <ProposalCard key={p.proposal_id} proposal={p} onOpenThread={props.onOpenThread} />
      ))}
      {isResult
        ? null
        : c.threads.map((t) => (
            <div key={t.thread_id} className="goose-msg-system">
              ⑂ Spun off “{t.title || "a thread"}” · runs while you&apos;re away
              {openThreadButton(t)}
            </div>
          ))}
      {c.memories.map((m) => (
        <MemoryConfirm key={m.memory_id} memory={m} />
      ))}

      {c.citations.length > 0 ? (
        <ol className="goose-msg-sources" aria-label="Sources">
          {c.citations.map((x) => (
            <li key={x.n}>
              <button
                type="button"
                className="goose-msg-source"
                onClick={() => openRecord(x.table, x.id)}
              >
                <span>[{x.n}]</span>
                <span>{x.label}</span>
                {x.domain ? <span className="goose-chip">{x.domain}</span> : null}
              </button>
            </li>
          ))}
        </ol>
      ) : null}

      {meta.interrupted ? <div className="goose-msg-note">Stopped before finishing.</div> : null}
      {streaming ? null : <MessageActions text={text} onSpinOff={spinOff} />}
    </div>
  );
}
