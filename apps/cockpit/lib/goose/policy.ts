// Goose tool policy (T####### C-goose): one enforcement surface for text, voice, MCP, background
// and service requests. Pure logic — importable from node tests with relative `.ts` paths only.
import { createHash } from "node:crypto";
import { GOOSE_TOOL_DEFINITIONS, gooseToolDefinition, type GooseToolDefinition } from "./toolsRegistry.ts";

export type GoosePrincipalKind = "user" | "runtime" | "service" | "cos_work_item";

export type GoosePrincipal = {
  kind: GoosePrincipalKind;
  /** Set for runtime and user principals when known. */
  id?: string;
  /** CoS organizational write path (phase F work item). */
  cosWorkItem?: boolean;
  /** Service name for service principals. */
  serviceName?: string;
};

export type GoosePolicyChannel = "text" | "voice" | "mcp_request" | "background" | "service_request";

export type GooseRecordRef = { table: string; id: string };

export type ToolPolicyResult = { allowed: true } | { allowed: false; reason: string };

const CORE_KEY = "core";

/** Directory keys that unlock specialty tools beyond core lookups (product capability map). */
const INTENT_CAPABILITY_TOOLS: Record<string, readonly string[]> = {
  ask: [],
  plan: ["tasks"],
  investigate: ["activities", "timeline"],
  brief: ["dash", "goals"],
};

function deny(reason: string): ToolPolicyResult {
  return { allowed: false, reason };
}

export function assertToolAllowed(
  principal: GoosePrincipal,
  toolName: string,
  recordRefs: GooseRecordRef[],
  channel: GoosePolicyChannel,
): ToolPolicyResult {
  void recordRefs;
  void channel;
  const def = gooseToolDefinition(toolName);
  if (!def) return deny("unknown_tool");

  const risk = def.risk_class;
  if (risk === "ui" && principal.kind !== "user") {
    return deny("ui_tools_user_only");
  }
  if (risk === "org_write" && !(principal.kind === "cos_work_item" && principal.cosWorkItem === true)) {
    return deny("org_write_requires_cos_work_item");
  }
  if (principal.kind === "service" && risk !== "read") {
    return deny("service_principal_read_only");
  }
  if ((channel === "service_request" || channel === "mcp_request") && risk !== "read") {
    return deny("request_read_only");
  }
  return { allowed: true };
}

export function toolsForCapabilityKey(capabilityKey: string): GooseToolDefinition[] {
  return GOOSE_TOOL_DEFINITIONS.filter((d) => d.capability_key === capabilityKey || d.capability_key === CORE_KEY);
}

/** Resolve active tool names for one model step (§5.4 ordering). */
export function resolveActiveToolNames(input: {
  principal: GoosePrincipal;
  channel: GoosePolicyChannel;
  intent?: string | null;
  scopeCapabilityKeys?: readonly string[];
  pageCapabilityKey?: string | null;
  candidateNames: readonly string[];
}): string[] {
  const allowedSet = new Set<string>();
  const pushKey = (key: string) => {
    for (const def of toolsForCapabilityKey(key)) {
      if (!input.candidateNames.includes(def.name)) continue;
      if (assertToolAllowed(input.principal, def.name, [], input.channel).allowed) {
        allowedSet.add(def.name);
      }
    }
  };

  const intent = input.intent?.trim().toLowerCase();
  const hasIntent = Boolean(intent && INTENT_CAPABILITY_TOOLS[intent]);
  // No intent, no verified records and no page key (today's chat and thread turns): there is
  // nothing to narrow by, so every candidate the policy allows stays visible. Narrowing the
  // existing chat to `core` would hide tools it already has; enforcement is assertToolAllowed.
  if (!hasIntent && (input.scopeCapabilityKeys?.length ?? 0) === 0 && !input.pageCapabilityKey) {
    const allowed = input.candidateNames.filter(
      (name) => assertToolAllowed(input.principal, name, [], input.channel).allowed,
    );
    return allowed;
  }
  if (intent && INTENT_CAPABILITY_TOOLS[intent]) {
    for (const key of INTENT_CAPABILITY_TOOLS[intent]) pushKey(key);
  }
  for (const key of input.scopeCapabilityKeys ?? []) pushKey(key);
  if (input.pageCapabilityKey) pushKey(input.pageCapabilityKey);
  pushKey(CORE_KEY);

  const ordered: string[] = [];
  for (const name of input.candidateNames) {
    if (allowedSet.has(name)) ordered.push(name);
  }
  return ordered;
}

export function computePolicyVersion(instructions: string): string {
  const riskMap = GOOSE_TOOL_DEFINITIONS.map((d) => `${d.name}:${d.capability_key}:${d.risk_class}`).join("|");
  const allowlist = GOOSE_TOOL_DEFINITIONS.map((d) => d.name).join(",");
  return createHash("sha256").update(`${instructions}\0${allowlist}\0${riskMap}`).digest("hex");
}

export function isRegisteredCapabilityKey(key: string, registryKeys: ReadonlySet<string>): boolean {
  return key === CORE_KEY || registryKeys.has(key);
}