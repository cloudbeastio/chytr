/**
 * T####### — Integrations page redesign: one row per provider.
 *
 * Pure catalog + derivation helpers. No secrets ever pass through here: slot
 * status comes from `integration_slots_status()` (is_set / source / last4 /
 * non-secret config_value only), connections from `user_provider_connections`
 * (no tokens), Cursor and Chytr from their status RPCs (has_* booleans).
 *
 * "Active" means connected or configured. It is not a health check and not an
 * enable toggle. A partial setup stays Active and reports "k of n set".
 */

export type SlotStatus = {
  integration_key: string;
  slot: string;
  label: string;
  group_key: string;
  env_name: string | null;
  is_secret: boolean;
  multiline: boolean;
  generatable: boolean;
  is_set: boolean;
  source: string | null;
  last4: string | null;
  config_value: string | null;
};

export type Connection = {
  id: string;
  provider: string;
  label?: string | null;
  account_email?: string | null;
  created_at?: string;
};

export type CursorStatus = {
  ok?: boolean;
  has_api_key?: boolean;
  default_repo_url?: string | null;
  default_model?: string | null;
  updated_at?: string | null;
  error?: string;
};

export type ChytrStatus = {
  ok?: boolean;
  base_url?: string | null;
  has_api_key?: boolean;
  has_sync_key?: boolean;
  active?: boolean;
  updated_at?: string | null;
  mirror_rows?: number;
  error?: string;
};

export type IntegrationData = {
  slots: SlotStatus[];
  connections: Connection[];
  cursor: CursorStatus | null;
  chytr: ChytrStatus | null;
};

/** Where a field's value lives and which route writes it. */
export type FieldSource =
  | { kind: "slot"; key: string; slot: string }
  | { kind: "cursor"; field: "api_key" | "default_repo_url" | "default_model" }
  | { kind: "chytr"; field: "base_url" | "api_key" | "sync_key" };

export type FieldDef = {
  label: string;
  source: FieldSource;
  /** Secret input (password) vs plain text. */
  secret: boolean;
  multiline?: boolean;
  placeholder?: string;
};

export type ProviderGroup = "Workspace" | "Development" | "AI models" | "Social & marketing";
export const GROUPS: ProviderGroup[] = ["Workspace", "Development", "AI models", "Social & marketing"];

export type OAuthProvider = "google" | "github" | "x";

export type ProviderDef = {
  id: string;
  name: string;
  group: ProviderGroup | "Shared settings";
  purpose: string;
  /** Set only for Google, GitHub and X — the only providers /connect accepts. */
  oauth?: OAuthProvider;
  /** Primary action label while the provider is inactive. */
  action: string;
  info: string;
  fields: FieldDef[];
  /** Short glyph shown in the logo tile. */
  glyph: string;
};

const slot = (key: string, s: string, label: string, secret = true, extra: Partial<FieldDef> = {}): FieldDef => ({
  label,
  source: { kind: "slot", key, slot: s },
  secret,
  ...extra,
});

export const PROVIDERS: ProviderDef[] = [
  {
    id: "google",
    name: "Google",
    group: "Workspace",
    purpose: "Gmail, Calendar and Drive",
    oauth: "google",
    action: "Add account",
    glyph: "G",
    info: "Choose a Google account and grant read-only access to Gmail, Calendar and Drive. Existing accounts stay connected.",
    fields: [slot("google", "client_id", "OAuth client ID", false), slot("google", "client_secret", "OAuth client secret")],
  },
  {
    id: "notion",
    name: "Notion",
    group: "Workspace",
    purpose: "Meeting notes and documents",
    action: "Add token",
    glyph: "N",
    info: "Create an internal integration in Notion and add its token here. For meeting sync, share your meetings database with that integration and paste the database link.",
    fields: [
      slot("notion", "token", "Integration token"),
      slot("notion", "meetings_database", "Meetings database", false, { placeholder: "https://www.notion.so/…" }),
    ],
  },
  {
    id: "exa",
    name: "Exa",
    group: "Workspace",
    purpose: "Web search and research",
    action: "Add API key",
    glyph: "E",
    info: "Create a key in the Exa dashboard and add it to this workspace.",
    fields: [slot("exa", "api_key", "API key")],
  },
  {
    id: "github",
    name: "GitHub",
    group: "Development",
    purpose: "Repository access and wiki edits",
    oauth: "github",
    action: "Add account",
    glyph: "GH",
    info: "Choose a GitHub account and review repository access for wiki edits. App installation settings are separate from account access.",
    fields: [
      slot("github", "oauth_client_id", "OAuth client ID", false),
      slot("github", "oauth_client_secret", "OAuth client secret"),
      slot("github", "app_id", "App ID", false),
      slot("github", "app_installation_id", "Installation ID", false),
      slot("github", "app_private_key", "Private key (PEM)", true, { multiline: true }),
      slot("github", "webhook_secret", "Webhook secret"),
    ],
  },
  {
    id: "cursor",
    name: "Cursor Cloud",
    group: "Development",
    purpose: "Cloud agents and default repository",
    action: "Manage",
    glyph: "C",
    info: "The user API key runs agents as you. The MCP token is a separate workspace setting. Leave the model blank to use your Cursor default.",
    fields: [
      { label: "User API key", source: { kind: "cursor", field: "api_key" }, secret: true },
      {
        label: "Default repository",
        source: { kind: "cursor", field: "default_repo_url" },
        secret: false,
        placeholder: "https://github.com/your-org/your-repo",
      },
      {
        label: "Default model",
        source: { kind: "cursor", field: "default_model" },
        secret: false,
        placeholder: "Blank = Cursor default",
      },
      slot("cursor", "cloud_mcp_pat", "Cloud MCP PAT"),
    ],
  },
  {
    id: "vercel",
    name: "Vercel",
    group: "Development",
    purpose: "Verify incoming log events",
    action: "Set up drain",
    glyph: "V",
    info: "Use the matching signing secret for your Vercel drain. If you generate a new one, copy it once and configure the same value on the drain.",
    fields: [slot("vercel", "drain_signature_secret", "Drain signing secret")],
  },
  {
    id: "chytr",
    name: "Chytr",
    group: "Development",
    purpose: "Log drain",
    action: "Manage",
    glyph: "Ch",
    info: "The log drain's URL and keys live together. A replacement sync key must also be set in Chytr (CBMAIN_LOG_SYNC_KEY).",
    fields: [
      { label: "Base URL", source: { kind: "chytr", field: "base_url" }, secret: false, placeholder: "https://app.chytr.ai" },
      { label: "API key", source: { kind: "chytr", field: "api_key" }, secret: true, placeholder: "chk_…" },
      { label: "Log sync key", source: { kind: "chytr", field: "sync_key" }, secret: true },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    group: "AI models",
    purpose: "Claude models for Cockpit",
    action: "Add API key",
    glyph: "A",
    info: "Cockpit checks the new key with Anthropic before replacing the current key. A rejected key is not stored and the current key stays. No environment fallback.",
    fields: [slot("anthropic", "api_key", "API key")],
  },
  {
    id: "xai",
    name: "xAI",
    group: "AI models",
    purpose: "Grok models and management",
    action: "Add API key",
    glyph: "x",
    info: "The API key is used for model calls. The management key controls administrative operations. Update them separately.",
    fields: [slot("xai", "api_key", "API key"), slot("xai", "management_api_key", "Management key")],
  },
  {
    id: "x",
    name: "X",
    group: "Social & marketing",
    purpose: "Social publishing",
    oauth: "x",
    action: "Add account",
    glyph: "X",
    info: "Choose the X profile you want to authorize for posting. Give it a label to distinguish personal and brand accounts.",
    fields: [slot("x", "client_id", "Client ID", false), slot("x", "client_secret", "Client secret")],
  },
  {
    id: "resend",
    name: "Resend",
    group: "Social & marketing",
    purpose: "Newsletter delivery and signups",
    action: "Set up",
    glyph: "R",
    info: "The sender, audience and signup settings stay with the email service. Adding the webhook secret does not send a newsletter.",
    fields: [
      slot("resend", "api_key", "API key"),
      slot("resend", "webhook_secret", "Webhook signing secret"),
      slot("resend", "from_address", "From address", false),
      slot("resend", "reply_to", "Reply-to address", false),
      slot("resend", "default_newsletter_campaign_id", "Newsletter campaign", false),
      slot("resend", "test_recipient", "Test recipient", false),
      slot("resend", "signup_shared_secret", "Signup secret"),
    ],
  },
  {
    id: "instagram",
    name: "Instagram",
    group: "Social & marketing",
    purpose: "Meta app credentials",
    action: "Set up app",
    glyph: "I",
    info: "Use the app ID and secret from your Meta app. This configures the app only. It does not authorize an Instagram account.",
    fields: [slot("instagram", "client_id", "Client ID", false), slot("instagram", "client_secret", "Client secret")],
  },
  {
    id: "tiktok",
    name: "TikTok",
    group: "Social & marketing",
    purpose: "TikTok app credentials",
    action: "Set up app",
    glyph: "T",
    info: "Use the client key and secret from TikTok for Developers. This configures the app only. It does not authorize a TikTok account.",
    fields: [slot("tiktok", "client_id", "Client key", false), slot("tiktok", "client_secret", "Client secret")],
  },
];

/** Shared platform setting, shown on the All tab only and not counted in tabs. */
export const OAUTH_SIGNING: ProviderDef = {
  id: "oauth-signing",
  name: "OAuth signing",
  group: "Shared settings",
  purpose: "Shared across account connections",
  action: "Configure",
  glyph: "◇",
  info: "This shared platform setting protects account authorization. It is separate from the provider list.",
  fields: [slot("integrations", "oauth_state_secret", "State signing secret")],
};

export type FieldState = {
  def: FieldDef;
  isSet: boolean;
  /** Plain-text (non-secret) value safe to display. */
  display: string | null;
  last4: string | null;
  /** workspace | legacy | env | … — only for slot fields. */
  origin: string | null;
  generatable: boolean;
  /** The slot row, when this is a slot field present in the catalog. */
  slot: SlotStatus | null;
};

export type ProviderState = {
  def: ProviderDef;
  active: boolean;
  status: string;
  accounts: Connection[];
  fields: FieldState[];
  setCount: number;
};

function slotFor(data: IntegrationData, key: string, s: string): SlotStatus | null {
  return data.slots.find((x) => x.integration_key === key && x.slot === s) ?? null;
}

export function fieldState(def: FieldDef, data: IntegrationData): FieldState {
  const src = def.source;
  if (src.kind === "slot") {
    const row = slotFor(data, src.key, src.slot);
    return {
      def,
      isSet: !!row?.is_set,
      display: row && !row.is_secret ? row.config_value : null,
      last4: row?.last4 ?? null,
      origin: row?.is_set ? row.source ?? null : null,
      generatable: !!row?.generatable,
      slot: row,
    };
  }
  if (src.kind === "cursor") {
    const c = data.cursor;
    const val =
      src.field === "api_key" ? null : src.field === "default_repo_url" ? c?.default_repo_url ?? null : c?.default_model ?? null;
    return {
      def,
      isSet: src.field === "api_key" ? !!c?.has_api_key : !!val,
      display: val,
      last4: null,
      origin: null,
      generatable: false,
      slot: null,
    };
  }
  const ch = data.chytr;
  const isSet =
    src.field === "base_url" ? !!ch?.base_url : src.field === "api_key" ? !!ch?.has_api_key : !!ch?.has_sync_key;
  return {
    def,
    isSet,
    display: src.field === "base_url" ? ch?.base_url ?? null : null,
    last4: null,
    origin: null,
    // The drain's own Vault secret wins over the chytr.log_sync_key slot in
    // chytr-log-ingest, so the sync key is generated into the drain (client-side
    // random value posted to /chytr), not into the slot.
    generatable: src.field === "sync_key",
    slot: null,
  };
}

function accountName(c: Connection): string {
  const who = c.account_email || c.provider;
  return c.label ? `${who} · ${c.label}` : who;
}

export function connectionLabel(c: Connection): string {
  return accountName(c);
}

export function providerState(def: ProviderDef, data: IntegrationData): ProviderState {
  const fields = def.fields.map((f) => fieldState(f, data));
  const setCount = fields.filter((f) => f.isSet).length;
  const accounts = def.oauth ? data.connections.filter((c) => c.provider === def.oauth) : [];

  let active: boolean;
  if (def.oauth) active = accounts.length > 0;
  else if (def.id === "cursor") active = !!data.cursor?.has_api_key;
  else if (def.id === "chytr") active = !!data.chytr?.active || setCount > 0;
  else active = setCount > 0;

  let status: string;
  if (def.oauth) {
    status =
      accounts.length === 1 ? accountName(accounts[0]) : accounts.length ? `${accounts.length} accounts` : "Not connected";
  } else if (!active) {
    status = "Not configured";
  } else if (def.id === "chytr" && data.chytr?.active) {
    status = "Enabled";
  } else if (def.id === "cursor") {
    status = "API key set";
  } else if (fields.length === 1) {
    status = fields[0].last4 ? `Configured · ····${fields[0].last4}` : "Configured";
  } else {
    status = `${setCount} of ${fields.length} set`;
  }
  return { def, active, status, accounts, fields, setCount };
}

export function purposeLine(p: ProviderState, data: IntegrationData): string {
  if (p.def.id === "chytr" && typeof data.chytr?.mirror_rows === "number") {
    return `Log drain · ${data.chytr.mirror_rows.toLocaleString()} mirrored rows`;
  }
  return p.def.purpose;
}

export type Tab = 0 | 1 | 2;
export const TAB_NAMES = ["All", "Active", "Inactive"] as const;

export function matchesTab(p: ProviderState, tab: Tab): boolean {
  return tab === 0 || p.active === (tab === 1);
}

export function matchesQuery(p: ProviderState, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    p.def.name,
    p.def.purpose,
    p.def.group,
    ...p.def.fields.map((f) => f.label),
    ...p.accounts.map(accountName),
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

/** Field's status line in the Manage panel. Never a secret value. */
export function fieldStatusLine(f: FieldState): string {
  if (!f.isSet) {
    if (f.def.source.kind === "cursor" && f.def.source.field === "default_model") return "Cursor default";
    return "Not set here";
  }
  if (f.display) return f.display;
  const parts = ["Set"];
  if (f.last4) parts[0] = `Set · ····${f.last4}`;
  if (f.origin && f.origin !== "workspace") parts.push("legacy/env fallback");
  return parts.join(" · ");
}

export function isAnthropicKey(f: FieldDef): boolean {
  return f.source.kind === "slot" && f.source.key === "anthropic" && f.source.slot === "api_key";
}

export function randomSyncKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `chysync_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
