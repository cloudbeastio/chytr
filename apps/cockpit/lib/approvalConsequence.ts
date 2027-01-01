import type { Approval } from "@/lib/types";
import { closeAckApproveText } from "@/lib/closeAckPrs";

export type ApprovalConsequence = {
  approve: string;
  reject: string;
  /**
   * The "Backlog" dismiss action (T#######, every card since T#######):
   * dismisses the card only, no reject side effect on the linked task.
   */
  backlog: string;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function onApprove(a: Approval): Record<string, unknown> | null {
  return asRecord(a.on_approve);
}

function fieldsOf(a: Approval): Record<string, unknown> {
  return asRecord(onApprove(a)?.fields) ?? {};
}

function fkLabelsOf(a: Approval): Record<string, string> {
  const fromEnrich = a.fk_labels ?? {};
  const meta = asRecord(asRecord(a.metadata)?.card_display)?.fk_labels;
  const fromMeta = asRecord(meta) ?? {};
  const out: Record<string, string> = { ...fromEnrich };
  for (const [k, v] of Object.entries(fromMeta)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

const TABLE_NOUN: Record<string, string> = {
  accounts: "Account",
  contacts: "Contact",
  deals: "Deal",
  projects: "Project",
  campaigns: "Campaign",
  territories: "Territory",
};

function tableNoun(a: Approval): string {
  const table = String(onApprove(a)?.table ?? "");
  return TABLE_NOUN[table] ?? (table ? table.replace(/s$/, "") : "entity");
}

function entityName(a: Approval): string {
  const f = fieldsOf(a);
  const name =
    (typeof f.full_name === "string" && f.full_name) ||
    (typeof f.name === "string" && f.name) ||
    "";
  if (name.trim()) return name.trim();
  const title = (a.title || "").replace(/^(create|new)\s+\w+:\s*/i, "");
  return title.trim() || "this entity";
}

function taskIds(a: Approval): string[] {
  const fromMeta = a.metadata?.task_ids;
  const fromOa = onApprove(a)?.task_ids;
  const raw = Array.isArray(fromMeta)
    ? fromMeta
    : Array.isArray(fromOa)
      ? fromOa
      : [];
  return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function taskLabel(a: Approval): string {
  const ids = taskIds(a);
  const first = ids[0];
  const short = first ? a.task_short_ids?.[first] : null;
  const title = (a.title || "").replace(/^(promote|close|proposed task):\s*/i, "");
  if (short && title) return `${short} ${title}`;
  if (short) return short;
  return title || "this task";
}

function mergeNames(a: Approval): { loser: string; winner: string; noun: string } {
  const display = asRecord(asRecord(a.metadata)?.card_display);
  const endpoints = asRecord(display?.endpoints);
  const loser =
    (typeof endpoints?.loser_name === "string" && endpoints.loser_name) ||
    (typeof endpoints?.from_name === "string" && endpoints.from_name) ||
    "loser";
  const winner =
    (typeof endpoints?.winner_name === "string" && endpoints.winner_name) ||
    (typeof endpoints?.to_name === "string" && endpoints.to_name) ||
    "winner";
  const table = String(
    onApprove(a)?.table ||
      asRecord(a.metadata)?.record_table ||
      asRecord(a.item_snapshot)?.record_table ||
      "accounts",
  );
  return { loser, winner, noun: TABLE_NOUN[table] ?? "records" };
}

function approvalConsequenceBase(a: Approval): Omit<ApprovalConsequence, "backlog"> & { backlog?: string } {
  switch (a.item_type) {
    case "wiki_task_proposed": {
      const t = taskLabel(a);
      return {
        approve: `move ${t} from backlog to todo`,
        reject: `cancel ${t}`,
      };
    }
    case "task_promote": {
      // T#######: Reject now CANCELS the task (was a no-op dismiss); Backlog
      // is the new home for that old "leave it in backlog" behavior.
      const t = taskLabel(a);
      return {
        approve: `move ${t} from backlog to todo`,
        reject: `cancel ${t} — it will not be worked`,
        backlog: `dismiss this card — ${t} stays in backlog`,
      };
    }
    case "task_close_ack": {
      // T#######: approving a close-ack MERGES the linked PR(s) — say which.
      const t = taskLabel(a);
      return {
        approve: closeAckApproveText(t, a.close_ack_prs, a.close_ack_skipped_prs),
        reject: `send ${t} back to doing`,
      };
    }
    case "graph_entity_create":
    case "project_create": {
      const n = `${tableNoun(a)} ${entityName(a)}`;
      const fks = fkLabelsOf(a);
      const fkBit = Object.values(fks).length
        ? ` (via ${Object.values(fks).join(", ")})`
        : "";
      return {
        approve: `create ${n}${fkBit}`,
        reject: `do not create ${n}`,
      };
    }
    case "graph_entity_merge":
    case "merge_proposal": {
      const { loser, winner, noun } = mergeNames(a);
      return {
        approve: `merges ${loser} into ${winner}`,
        reject: `leave the 2 ${noun.toLowerCase()}s separate`,
      };
    }
    case "graph_entity_update":
      return {
        approve: `update ${tableNoun(a)} ${entityName(a)}`,
        reject: `leave ${tableNoun(a)} ${entityName(a)} unchanged`,
      };
    case "graph_entity_link":
      return {
        approve: `link ${entityName(a)}`,
        reject: `do not link`,
      };
    case "content_publish": {
      // T#######: approving sends email or posts in public, so say when.
      const at = asRecord(a.item_snapshot)?.scheduled_for;
      const d = typeof at === "string" ? new Date(at) : null;
      const when = d && !Number.isNaN(d.getTime()) ? ` at ${d.toLocaleString()}` : " at the time on this card";
      return {
        approve: `send it${when}. It cannot be taken back once it is sent`,
        reject: "do not send it. It goes back to being a draft",
        backlog: "dismiss this card. The item goes back to being a draft",
      };
    }
    case "stage2_identity":
      return {
        approve: `add alias from this card`,
        reject: `do not add alias`,
      };
    // These change something on approve; the default text below would deny it (T#######).
    case "content_publish":
      return {
        approve: "send or post this at the time on the card",
        reject: "do not send it",
      };
    case "task_schedule_enable":
      return {
        approve: "start this schedule",
        reject: "leave it off",
      };
    case "workflow_enable":
      return {
        approve: "turn this workflow on",
        reject: "leave it off",
      };
    case "background_job_enable":
      return {
        approve: "turn this job on",
        reject: "leave it off",
      };
    case "agent_setup":
      return {
        approve: "add this agent and its pickup routine",
        reject: "do not add it",
      };
    default:
      return {
        approve: "record decision — nothing minted",
        reject: "dismiss — nothing minted",
      };
  }
}

export function approvalConsequence(a: Approval): ApprovalConsequence {
  const c = approvalConsequenceBase(a);
  return {
    ...c,
    backlog: c.backlog ?? "dismiss this card only — no task or entity is changed",
  };
}
