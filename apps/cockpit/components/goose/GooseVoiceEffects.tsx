"use client";

import type { GooseDataParts, GooseProposalCard, GooseShowPayload } from "@/lib/goose/contracts";
import { ProposalCard } from "./ProposalCard";
import { ShowList } from "./ShowList";

export type VoiceEffectChunk = {
  type: string;
  data?: unknown;
};

function isShow(data: unknown): data is GooseShowPayload {
  return !!data && typeof data === "object" && typeof (data as { key?: unknown }).key === "string";
}

function isProposal(data: unknown): data is GooseProposalCard {
  return !!data && typeof data === "object" && typeof (data as { proposal_id?: unknown }).proposal_id === "string";
}

export function GooseVoiceEffects({ effects }: { effects: VoiceEffectChunk[] }) {
  const shows: GooseShowPayload[] = [];
  const proposals: GooseProposalCard[] = [];
  const memories: GooseDataParts["memory"][] = [];

  for (const fx of effects) {
    if (fx.type === "data-show" && isShow(fx.data)) shows.push(fx.data);
    if (fx.type === "data-proposal" && isProposal(fx.data)) proposals.push(fx.data);
    if (fx.type === "data-memory" && fx.data && typeof fx.data === "object") {
      memories.push(fx.data as GooseDataParts["memory"]);
    }
  }

  if (!shows.length && !proposals.length && !memories.length) return null;

  return (
    <div className="goose-voice-effects">
      {shows.map((s, i) => (
        <ShowList key={`${s.key}-${i}`} payload={s} />
      ))}
      {proposals.map((p) => (
        <ProposalCard key={p.proposal_id} proposal={p} />
      ))}
      {memories.map((m) => (
        <p key={m.memory_id} className="goose-voice-memory">
          Remember: {m.content} (pending your Keep)
        </p>
      ))}
    </div>
  );
}