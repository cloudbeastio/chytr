/**
 * T####### — delivery-state chip label for a per-work-item message.
 * Pure (no React, no `@/` imports) so tests import it directly under node.
 */

export type MessageChipInput = {
  state: string;
  channel?: string | null;
  escalation_level?: number | null;
};

/** Maps onto the shared `.chip-ok|warn|crit|off` classes. */
export type MessageChipKind = "off" | "ok" | "warn" | "crit";

const CHANNEL_LABEL: Record<string, string> = {
  piggyback: "piggyback",
  messenger: "messenger",
  fresh_run: "fresh run",
};

export function messageStateLabel(m: MessageChipInput): string {
  switch (m.state) {
    case "queued":
      return "Queued";
    case "delivered": {
      const ch = m.channel ? CHANNEL_LABEL[m.channel] ?? m.channel : null;
      return ch ? `Delivered · ${ch}` : "Delivered";
    }
    case "acked":
      return "Acked";
    case "escalated":
      return (m.escalation_level ?? 0) >= 2
        ? "Escalated to the operator"
        : "Escalated to CoS";
    case "refused":
      return "Refused";
    case "closed":
      return "Closed";
    default:
      return m.state;
  }
}

/**
 * T####### — how the message reached the session, shown on every message that has a
 * channel (the state chip alone drops it once a message is acked or escalated).
 * Null when the message has not been delivered by any channel yet.
 */
export function messageChannelLabel(channel?: string | null): string | null {
  if (!channel) return null;
  return CHANNEL_LABEL[channel] ?? channel;
}

export function messageStateKind(state: string): MessageChipKind {
  switch (state) {
    case "acked":
      return "ok";
    case "escalated":
      return "warn";
    case "refused":
      return "crit";
    default:
      return "off";
  }
}
