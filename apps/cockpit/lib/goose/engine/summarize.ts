// Goose rolling summary (T#######, design §5.1 step 6, §5.5; review B3, minor 11).
// One summary per (thread, domain key). A domain's summary only ever holds that domain's turns,
// so no digest can carry a fact across the wall. The upsert takes an advisory lock in SQL and
// refuses a stale write, so two tabs cannot clobber each other.
import { generateText, type LanguageModel } from "ai";
import type { ActorRpc, GooseState, GooseWriter } from "./actor";
import { domainKey, transcriptRows, type TranscriptRow } from "./context";
import { SUMMARIZE_SYSTEM } from "./prompts";

/** The newest turns are sent verbatim each turn, so they are never summarized. */
export const SUMMARY_KEEP_RECENT = 10;
/** Do not summarize until this many unsummarized turns sit behind the recent window. */
export const SUMMARY_MIN_NEW = 8;
export const SUMMARY_FETCH = 60;

const SKIP_KINDS = new Set(["context_copy", "status_change", "error"]);

/** Rows a summary for this domain key may contain. NULL context = page turns only. */
export function summaryRowsForKey(rows: TranscriptRow[], contextDomain: string | null): TranscriptRow[] {
  return rows.filter((r) => {
    if (SKIP_KINDS.has(r.kind)) return false;
    if (contextDomain === null) return r.domain === null;
    return r.domain === contextDomain || r.domain === "shared";
  });
}

export function pickRowsToSummarize(rows: TranscriptRow[], uptoCreatedAt: string | null): TranscriptRow[] {
  let candidates = rows.slice(0, Math.max(0, rows.length - SUMMARY_KEEP_RECENT));
  if (uptoCreatedAt) candidates = candidates.filter((r) => r.createdAt > uptoCreatedAt);
  return candidates.length < SUMMARY_MIN_NEW ? [] : candidates;
}

export function renderForSummary(rows: TranscriptRow[]): string {
  return rows
    .filter((r) => r.content.trim())
    .map((r) => `${r.role === "user" ? "User" : "Goose"}${r.contextLabel ? ` (on ${r.contextLabel})` : ""}: ${r.content.trim().slice(0, 1200)}`)
    .join("\n");
}

export async function maybeSummarize(
  deps: { rpc: ActorRpc; state: GooseState; w: GooseWriter; model: LanguageModel },
  input: { threadId: string; contextDomain: string | null },
): Promise<{ summarized: boolean; reason?: string }> {
  const { rpc, state, w, model } = deps;
  try {
    const key = domainKey(input.contextDomain);
    const prev = await state.summary(input.threadId, key);
    const all = transcriptRows(
      await rpc("goose_thread_transcript", { p_thread_id: input.threadId, p_domain: input.contextDomain, p_last_n: SUMMARY_FETCH }),
    );
    const pick = pickRowsToSummarize(summaryRowsForKey(all, input.contextDomain), prev?.uptoCreatedAt ?? null);
    if (!pick.length) return { summarized: false, reason: "not_enough_new_turns" };
    const { text, usage } = await generateText({
      model,
      system: SUMMARIZE_SYSTEM,
      prompt: `Previous summary:\n${prev?.summary ?? "(none)"}\n\nNew turns:\n${renderForSummary(pick)}`,
      maxOutputTokens: 600,
      maxRetries: 1,
    });
    try {
      await w.recordUsage({ tokensIn: usage.inputTokens ?? 0, tokensOut: usage.outputTokens ?? 0 });
    } catch {
      // usage accounting is best effort here
    }
    const summary = text.trim().slice(0, 4000);
    if (!summary) return { summarized: false, reason: "empty_summary" };
    const ok = await w.summaryUpsert({
      threadId: input.threadId,
      domainKey: key,
      uptoMessageId: pick[pick.length - 1].id,
      summary,
    });
    return ok ? { summarized: true } : { summarized: false, reason: "stale_write" };
  } catch (e) {
    return { summarized: false, reason: `error: ${e instanceof Error ? e.message : String(e)}` };
  }
}
