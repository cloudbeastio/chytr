/**
 * Pure entity markdown patcher — sync-inverse of extract*Fields in sync-cb-main.mjs.
 * Deno/Edge primary; Node twin at scripts/lib/entity-md-patch.mjs.
 */
import matter from "npm:gray-matter@4.0.3";

export type EntityKind = "account" | "contact" | "deal" | "project" | "campaign";

export type PatchFields = Record<string, string | number | null | undefined | unknown>;

export type PatchResult = {
  markdown: string;
  clearedFields: string[];
  changedFields: string[];
  errors: string[];
};

const EDITABLE_FIELDS_BY_KIND: Record<EntityKind, string[]> = {
  account: [
    "summary",
    "industry",
    "website",
    "domain",
    "headquarters_city",
    "headquarters_country",
    "employee_count_range",
    "annual_revenue_range",
  ],
  contact: [
    "full_name",
    "first_name",
    "last_name",
    "email",
    "title",
    "location",
    "linkedin_url",
    "summary",
    "account_id",
  ],
  deal: ["name", "stage", "value", "amount_cents", "close_date", "account_id"],
  project: [
    "name",
    "status",
    "start_date",
    "end_date",
    "classification",
    "repos",
    "repo_url",
    "account_id",
    "deal_id",
    "client_account_id",
  ],
  campaign: ["name", "description", "goal", "status", "start_date", "end_date"],
};

const DEAL_STAGE_TO_WIKI: Record<string, string> = {
  Lead: "lead",
  Qualification: "qualification",
  Discovery: "discovery",
  "Value Proposition": "value proposition",
  Proposal: "proposal",
  Negotiate: "negotiation",
  Contract: "contract",
  "Closed Won": "won",
  "Closed Lost": "lost",
};

const PROJECT_STATUS_TO_WIKI: Record<string, string> = {
  active: "active",
  paused: "paused",
  stuck: "stuck",
  completed: "completed",
  cancelled: "cancelled",
};

const CAMPAIGN_STATUS_TO_WIKI: Record<string, string> = {
  draft: "planning",
  active: "active",
  paused: "paused",
  completed: "completed",
  archived: "archived",
};

const DEAL_STAGE_MAP: Record<string, string> = {
  lead: "Lead",
  qualification: "Qualification",
  discovery: "Discovery",
  "value proposition": "Value Proposition",
  proposal: "Proposal",
  negotiation: "Negotiate",
  negotiate: "Negotiate",
  contract: "Contract",
  won: "Closed Won",
  "closed won": "Closed Won",
  "closed-won": "Closed Won",
  lost: "Closed Lost",
  "closed lost": "Closed Lost",
  "closed-lost": "Closed Lost",
};

const PROJECT_STATUS_MAP: Record<string, string> = {
  planning: "active",
  active: "active",
  paused: "paused",
  stuck: "stuck",
  complete: "completed",
  completed: "completed",
  cancelled: "cancelled",
  canceled: "cancelled",
};

const CAMPAIGN_STATUS_MAP: Record<string, string> = {
  planning: "draft",
  draft: "draft",
  active: "active",
  paused: "paused",
  completed: "completed",
  complete: "completed",
  closed: "completed",
  "closed-won": "completed",
  "closed won": "completed",
  "closed-lost": "archived",
  "closed lost": "archived",
  archived: "archived",
};

const PROJECT_CLASSIFICATIONS = ["internal", "client", "partner"];

export function listEditableFields(kind: EntityKind): string[] {
  return [...(EDITABLE_FIELDS_BY_KIND[kind] ?? [])];
}

export function patchEntityMarkdown(
  kind: EntityKind,
  markdown: string,
  fields: PatchFields,
  opts?: { updatedBy?: string; nowIso?: string },
): PatchResult {
  const errors: string[] = [];
  const clearedFields: string[] = [];
  const changedFields: string[] = [];
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const updatedBy = opts?.updatedBy ?? "cockpit-ui";

  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(markdown);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { markdown, clearedFields: [], changedFields: [], errors: [`Invalid YAML frontmatter: ${msg}`] };
  }

  const fm: Record<string, unknown> = { ...(parsed.data ?? {}) };
  let body = parsed.content ?? "";
  const originalId = fm.id;

  const prevCleared = new Set(
    Array.isArray(fm.cleared) ? fm.cleared.map((x) => String(x)) : [],
  );

  const patchers = PATCHERS_BY_KIND[kind];
  if (!patchers) {
    return { markdown, clearedFields: [], changedFields: [], errors: [`Unknown entity kind: ${kind}`] };
  }

  for (const [dbField, rawVal] of Object.entries(fields)) {
    if (rawVal === undefined) continue;

    const patcher = patchers[dbField];
    if (!patcher) {
      errors.push(`Field not editable for ${kind}: ${dbField}`);
      continue;
    }

    const result = patcher({ value: rawVal, fm, body, errors, kind });

    if (result.applied) {
      if (rawVal === null) {
        clearedFields.push(dbField);
        prevCleared.add(dbField);
      } else {
        changedFields.push(dbField);
        prevCleared.delete(dbField);
      }
    }

    if (result.fm) Object.assign(fm, result.fm);
    if (result.body !== undefined) body = result.body;
  }

  if (fields.headquarters_city !== undefined || fields.headquarters_country !== undefined) {
    const hqResult = applyDerivedHq(fm, fields);
    if (hqResult.cleared) {
      if (!clearedFields.includes("headquarters_city")) clearedFields.push("headquarters_city");
      if (!clearedFields.includes("headquarters_country")) clearedFields.push("headquarters_country");
    } else if (hqResult.changed) {
      if (fields.headquarters_city != null && !changedFields.includes("headquarters_city")) {
        changedFields.push("headquarters_city");
      }
      if (fields.headquarters_country != null && !changedFields.includes("headquarters_country")) {
        changedFields.push("headquarters_country");
      }
    }
  }

  if (fields.value !== undefined || fields.amount_cents !== undefined) {
    const valResult = applyDerivedDealValue(body, fields);
    if (valResult.body !== undefined) body = valResult.body;
    if (valResult.cleared) {
      for (const f of ["value", "amount_cents"] as const) {
        if (fields[f] === null && !clearedFields.includes(f)) clearedFields.push(f);
      }
    } else if (fields.value != null || fields.amount_cents != null) {
      if (fields.value != null && !changedFields.includes("value")) changedFields.push("value");
      if (fields.amount_cents != null && !changedFields.includes("amount_cents")) {
        changedFields.push("amount_cents");
      }
    }
  }

  if (changedFields.length === 0 && clearedFields.length === 0) {
    return { markdown, clearedFields, changedFields, errors };
  }

  if (originalId != null) fm.id = originalId;

  fm.updated_at = nowIso;
  fm.cleared = [...prevCleared].sort();

  body = appendUpdateHistory(body, nowIso, updatedBy, [...changedFields, ...clearedFields]);

  const out = matter.stringify(body, fm, { lineWidth: -1, noRefs: true });

  return {
    markdown: out.endsWith("\n") ? out : `${out}\n`,
    clearedFields: [...new Set(clearedFields)],
    changedFields: [...new Set(changedFields)],
    errors,
  };
}

// ---- transforms (mirror scripts/lib/transforms.mjs) -----------------------

function extractSection(body: string, heading: string): string | null {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^##\\s+${escaped}\\s*$`, "im");
  const match = re.exec(body);
  if (!match) return null;
  const start = match.index + match[0].length;
  const nextHeading = /^##\s+/m.exec(body.slice(start));
  const end = nextHeading ? start + nextHeading.index : body.length;
  return body.slice(start, end).trim();
}

function fmStr(val: unknown): string | null {
  if (val == null) return null;
  const s = String(val).trim();
  return s || null;
}

function splitFullName(fullName: string | null): { first_name: string | null; last_name: string | null } {
  if (!fullName) return { first_name: null, last_name: null };
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return { first_name: parts[0], last_name: null };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

function parseHQ(hq: string | null): { headquarters_city?: string; headquarters_country?: string } {
  if (!hq) return {};
  const parts = String(hq).split(",").map((p) => p.trim());
  if (parts.length >= 3) {
    return { headquarters_city: parts[0], headquarters_country: parts[parts.length - 1] };
  }
  if (parts.length === 2) {
    return { headquarters_city: parts[0], headquarters_country: parts[1] };
  }
  return { headquarters_city: parts[0] };
}

function mapDealStage(s: string | null): string | null {
  if (!s) return null;
  return DEAL_STAGE_MAP[String(s).trim().toLowerCase()] ?? null;
}

function mapProjectStatus(s: string | null): string | null {
  if (!s) return null;
  return PROJECT_STATUS_MAP[String(s).trim().toLowerCase()] ?? null;
}

function mapCampaignStatus(s: string | null): string | null {
  if (!s) return null;
  return CAMPAIGN_STATUS_MAP[String(s).trim().toLowerCase()] ?? null;
}

function mapProjectClassification(s: string | null): string | null {
  if (!s) return null;
  const v = String(s).trim().toLowerCase();
  return PROJECT_CLASSIFICATIONS.includes(v) ? v : null;
}

// ---- patch helpers ---------------------------------------------------------

type PatchCtx = {
  value: unknown;
  fm: Record<string, unknown>;
  body: string;
  errors: string[];
  kind: EntityKind;
};

type PatchOutcome = { applied?: boolean; fm?: Record<string, unknown>; body?: string };

function slugFromFk(val: unknown): string | null {
  if (val == null) return null;
  if (typeof val === "object" && val !== null) {
    const o = val as Record<string, unknown>;
    if (o.account_slug) return String(o.account_slug).toLowerCase();
    if (o.deal_slug) return String(o.deal_slug).toLowerCase();
    if (o.slug) return String(o.slug).toLowerCase();
  }
  const s = String(val).trim();
  if (!s) return null;
  const base = s.split("/").pop() ?? s;
  return base.replace(/\.md$/i, "").toLowerCase();
}

function applyDerivedHq(
  fm: Record<string, unknown>,
  fields: PatchFields,
): { cleared: boolean; changed: boolean } {
  const cityClear = fields.headquarters_city === null;
  const countryClear = fields.headquarters_country === null;
  if (cityClear || countryClear) {
    fm.hq = "";
    return { cleared: true, changed: false };
  }

  const existing = parseHQ(fmStr(fm.hq));
  const city =
    fields.headquarters_city !== undefined
      ? fields.headquarters_city == null
        ? null
        : String(fields.headquarters_city).trim()
      : existing.headquarters_city ?? null;
  const country =
    fields.headquarters_country !== undefined
      ? fields.headquarters_country == null
        ? null
        : String(fields.headquarters_country).trim()
      : existing.headquarters_country ?? null;

  if (!city && !country) {
    fm.hq = "";
    return { cleared: true, changed: false };
  }
  if (city && country) fm.hq = `${city}, ${country}`;
  else if (city) fm.hq = city;
  else fm.hq = country;
  return { cleared: false, changed: true };
}

function applyDerivedDealValue(
  body: string,
  fields: PatchFields,
): { body?: string; cleared: boolean } {
  if (fields.value === null || fields.amount_cents === null) {
    return { body: setKeyPropsRow(body, "Deal Value", ""), cleared: true };
  }
  let num: number | null = null;
  if (fields.value != null) num = Number(fields.value);
  else if (fields.amount_cents != null) num = Number(fields.amount_cents) / 100;
  if (num == null || Number.isNaN(num)) return { cleared: false };
  return { body: setKeyPropsRow(body, "Deal Value", formatDealValue(num)), cleared: false };
}

function formatDealValue(num: number): string {
  if (!Number.isFinite(num)) return "";
  return `$${Math.round(num).toLocaleString("en-US")}`;
}

function setSection(body: string, heading: string, content: string): string {
  const existing = extractSection(body, heading);
  const trimmed = (content ?? "").trim();
  if (existing != null) {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^##\\s+${escaped}\\s*\\n)([\\s\\S]*?)(?=^##\\s+|$)`, "m");
    if (re.test(body)) {
      if (!trimmed) return body.replace(re, "");
      return body.replace(re, `$1${trimmed}\n\n`);
    }
  }
  if (!trimmed) return body;
  const h1End = body.search(/^#\s+/m);
  const insertAt = h1End >= 0 ? body.indexOf("\n", h1End) + 1 : 0;
  return `${body.slice(0, insertAt)}\n## ${heading}\n${trimmed}\n${body.slice(insertAt)}`;
}

function setH1(body: string, title: string): string {
  const trimmed = (title ?? "").trim();
  if (!trimmed) return body;
  if (/^#\s+/m.test(body)) {
    return body.replace(/^#\s+.+$/m, `# ${trimmed}`);
  }
  return `# ${trimmed}\n\n${body}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function setKeyPropsRow(body: string, propertyLabel: string, value: string): string {
  const section = extractSection(body, "Key Properties");
  const header = "| Property | Value |\n|---|---|";
  const rowRe = new RegExp(`^\\|\\s*${escapeRe(propertyLabel)}\\s*\\|\\s*(.*?)\\s*\\|`, "im");

  let tableBody: string;
  if (section) {
    const lines = section.split("\n");
    const dataLines = lines.filter((l) => /^\|/.test(l) && !/^\|\s*[-:]+/.test(l));
    let found = false;
    const outLines = dataLines.map((line) => {
      if (rowRe.test(line)) {
        found = true;
        return `| ${propertyLabel} | ${value || ""} |`;
      }
      return line;
    });
    if (!found && value) outLines.push(`| ${propertyLabel} | ${value} |`);
    else if (!found && !value) return body;
    tableBody = outLines.join("\n");
  } else if (!value) {
    return body;
  } else {
    tableBody = `| ${propertyLabel} | ${value} |`;
  }

  const newSection = `${header}\n${tableBody}`;
  const escaped = "Key Properties".replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const secRe = new RegExp(`(^##\\s+${escaped}\\s*\\n)([\\s\\S]*?)(?=^##\\s+|$)`, "m");
  if (secRe.test(body)) {
    return body.replace(secRe, `$1${newSection}\n\n`);
  }
  const h1End = body.search(/^#\s+/m);
  const insertAt = h1End >= 0 ? body.indexOf("\n", h1End) + 1 : 0;
  return `${body.slice(0, insertAt)}\n## Key Properties\n\n${newSection}\n\n${body.slice(insertAt)}`;
}

/**
 * Patch Related Entities account link (contact works-at / deal account).
 * Edge record-update will patch the account file's other half in Phase 3.
 */
function patchRelatedAccount(
  body: string,
  slug: string | null,
  relLabel: "works-at" | "account" = "account",
): string {
  const section = extractSection(body, "Related Entities");
  const accountLineRe = /\]\((?:\.\.\/)*(?:entities\/)?accounts\/[a-z0-9][a-z0-9-]*\.md\)/gi;
  const lines = section ? section.split("\n").filter((l) => l.trim()) : [];
  const kept = lines.filter((l) => !accountLineRe.test(l));

  if (!slug) {
    if (!section) return body;
    return replaceSectionBody(body, "Related Entities", kept.join("\n"));
  }

  const link = `- [${titleCaseSlug(slug)}](../accounts/${slug}.md) — ${relLabel}`;
  kept.unshift(link);
  return replaceSectionBody(body, "Related Entities", kept.join("\n"));
}

function patchRelatedDeal(body: string, slug: string | null): string {
  const section = extractSection(body, "Related Entities");
  const dealLineRe = /\]\((?:\.\.\/)*(?:entities\/)?deals\/[a-z0-9][a-z0-9-]*\.md\)/gi;
  const lines = section ? section.split("\n").filter((l) => l.trim()) : [];
  const kept = lines.filter((l) => !dealLineRe.test(l));

  if (!slug) {
    if (!section) return body;
    return replaceSectionBody(body, "Related Entities", kept.join("\n"));
  }

  const link = `- [${titleCaseSlug(slug)}](../deals/${slug}.md) — deal`;
  kept.unshift(link);
  return replaceSectionBody(body, "Related Entities", kept.join("\n"));
}

function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function replaceSectionBody(body: string, heading: string, content: string): string {
  const trimmed = (content ?? "").trim();
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const secRe = new RegExp(`(^##\\s+${escaped}\\s*\\n)([\\s\\S]*?)(?=^##\\s+|$)`, "m");
  if (secRe.test(body)) {
    if (!trimmed) return body.replace(secRe, "");
    return body.replace(secRe, `$1${trimmed}\n\n`);
  }
  if (!trimmed) return body;
  return setSection(body, heading, trimmed);
}

function appendUpdateHistory(
  body: string,
  nowIso: string,
  updatedBy: string,
  fieldNames: string[],
): string {
  const date = nowIso.slice(0, 10);
  const fieldsNote = fieldNames.length ? fieldNames.join(", ") : "fields";
  const line = `- ${date} — Updated via ${updatedBy} (${fieldsNote})`;
  const section = extractSection(body, "Update History");
  if (section) {
    const escaped = "Update History".replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const secRe = new RegExp(`(^##\\s+${escaped}\\s*\\n)([\\s\\S]*?)(?=^##\\s+|$)`, "m");
    const newContent = `${line}\n${section.trim()}\n`;
    return body.replace(secRe, `$1${newContent}\n`);
  }
  return `${body.trimEnd()}\n\n## Update History\n${line}\n`;
}

const PATCHERS_BY_KIND: Record<EntityKind, Record<string, (ctx: PatchCtx) => PatchOutcome>> = {
  account: {
    summary: ({ value, body }) => ({
      applied: true,
      body: value == null ? setSection(body, "Summary", "") : setSection(body, "Summary", String(value)),
    }),
    industry: ({ value, body }) => ({
      applied: true,
      body: value == null ? setKeyPropsRow(body, "Industry", "") : setKeyPropsRow(body, "Industry", String(value)),
    }),
    website: ({ value, fm }) => ({
      applied: true,
      fm: { website: value == null ? "" : String(value).trim() },
    }),
    domain: ({ value, fm }) => ({
      applied: true,
      fm: { domain: value == null ? "" : String(value).trim() },
    }),
    headquarters_city: () => ({ applied: true }),
    headquarters_country: () => ({ applied: true }),
    employee_count_range: ({ value, fm }) => ({
      applied: true,
      fm: { employee_count_range: value == null ? "" : String(value).trim() },
    }),
    annual_revenue_range: ({ value, fm }) => ({
      applied: true,
      fm: { annual_revenue_range: value == null ? "" : String(value).trim() },
    }),
  },
  contact: {
    full_name: ({ value, body }) => {
      if (value == null) return { applied: false };
      return { applied: true, body: setH1(body, String(value)) };
    },
    first_name: ({ value, body }) => {
      if (value == null) return { applied: false };
      const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";
      const parts = splitFullName(h1);
      const last = parts.last_name ?? "";
      const name = last ? `${value} ${last}` : String(value);
      return { applied: true, body: setH1(body, name) };
    },
    last_name: ({ value, body }) => {
      if (value == null) return { applied: false };
      const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "";
      const parts = splitFullName(h1);
      const first = parts.first_name ?? h1;
      const name = value ? `${first} ${value}` : first;
      return { applied: true, body: setH1(body, name) };
    },
    email: ({ value, fm }) => ({
      applied: true,
      fm: { email: value == null ? "" : String(value).trim().toLowerCase() },
    }),
    title: ({ value, body }) => ({
      applied: true,
      body:
        value == null
          ? setKeyPropsRow(body, "Role / Title", "")
          : setKeyPropsRow(body, "Role / Title", String(value)),
    }),
    location: ({ value, fm }) => ({
      applied: true,
      fm: { location: value == null ? "" : String(value).trim() },
    }),
    linkedin_url: ({ value, fm }) => ({
      applied: true,
      fm: { linkedin_url: value == null ? "" : String(value).trim() },
    }),
    summary: ({ value, body }) => ({
      applied: true,
      body: value == null ? setSection(body, "Summary", "") : setSection(body, "Summary", String(value)),
    }),
    account_id: ({ value, body }) => ({
      applied: true,
      body: patchRelatedAccount(body, value == null ? null : slugFromFk(value), "works-at"),
    }),
  },
  deal: {
    name: ({ value, body }) => {
      if (value == null) return { applied: false };
      return { applied: true, body: setH1(body, String(value)) };
    },
    stage: ({ value, body, errors }) => {
      if (value == null) {
        return { applied: true, body: setKeyPropsRow(body, "Stage", "") };
      }
      const mapped = mapDealStage(String(value));
      if (!mapped) {
        errors.push(`Invalid deal stage: ${value}`);
        return { applied: false };
      }
      const wiki = DEAL_STAGE_TO_WIKI[mapped] ?? String(value).toLowerCase();
      return { applied: true, body: setKeyPropsRow(body, "Stage", wiki) };
    },
    value: () => ({ applied: true }),
    amount_cents: () => ({ applied: true }),
    close_date: ({ value, fm }) => ({
      applied: true,
      fm: { close_date: value == null ? "" : String(value).trim() },
    }),
    account_id: ({ value, body }) => ({
      applied: true,
      body: patchRelatedAccount(body, value == null ? null : slugFromFk(value), "account"),
    }),
  },
  project: {
    name: ({ value, body }) => {
      if (value == null) return { applied: false };
      return { applied: true, body: setH1(body, String(value)) };
    },
    status: ({ value, body, errors }) => {
      if (value == null) {
        return { applied: true, body: setKeyPropsRow(body, "Status", "") };
      }
      const mapped = mapProjectStatus(String(value));
      if (!mapped) {
        errors.push(`Invalid project status: ${value}`);
        return { applied: false };
      }
      const wiki = PROJECT_STATUS_TO_WIKI[mapped] ?? mapped;
      return { applied: true, body: setKeyPropsRow(body, "Status", wiki) };
    },
    start_date: ({ value, fm }) => ({
      applied: true,
      fm: { start_date: value == null ? "" : String(value).trim() },
    }),
    end_date: ({ value, fm }) => ({
      applied: true,
      fm: { end_date: value == null ? "" : String(value).trim() },
    }),
    classification: ({ value, fm, errors }) => {
      if (value == null) {
        return { applied: true, fm: { classification: "" } };
      }
      const mapped = mapProjectClassification(String(value));
      if (!mapped) {
        errors.push(`Invalid project classification: ${value}`);
        return { applied: false };
      }
      return { applied: true, fm: { classification: mapped } };
    },
    repos: ({ value, fm }) => {
      if (value == null) {
        return { applied: true, fm: { repos: [] } };
      }
      if (!Array.isArray(value)) return { applied: false };
      return { applied: true, fm: { repos: value } };
    },
    repo_url: () => ({ applied: true }),
    account_id: ({ value, body }) => ({
      applied: true,
      body: patchRelatedAccount(body, value == null ? null : slugFromFk(value), "account"),
    }),
    deal_id: ({ value, body }) => ({
      applied: true,
      body: patchRelatedDeal(body, value == null ? null : slugFromFk(value)),
    }),
    client_account_id: ({ value, fm }) => {
      if (value == null) {
        return { applied: true, fm: { client_account: "" } };
      }
      const slug = slugFromFk(value);
      return {
        applied: true,
        fm: { client_account: slug ? `entities/accounts/${slug}.md` : "" },
      };
    },
  },
  campaign: {
    name: ({ value, body }) => {
      if (value == null) return { applied: false };
      return { applied: true, body: setH1(body, String(value)) };
    },
    description: ({ value, body }) => ({
      applied: true,
      body: value == null ? setSection(body, "Summary", "") : setSection(body, "Summary", String(value)),
    }),
    goal: ({ value, body }) => ({
      applied: true,
      body: value == null ? setSection(body, "Objective", "") : setSection(body, "Objective", String(value)),
    }),
    status: ({ value, fm, errors }) => {
      if (value == null) {
        return { applied: true, fm: { status: "" } };
      }
      const mapped = mapCampaignStatus(String(value));
      if (!mapped) {
        errors.push(`Invalid campaign status: ${value}`);
        return { applied: false };
      }
      const wiki = CAMPAIGN_STATUS_TO_WIKI[mapped] ?? mapped;
      return { applied: true, fm: { status: wiki } };
    },
    start_date: ({ value, fm }) => ({
      applied: true,
      fm: { start_date: value == null ? "" : String(value).trim() },
    }),
    end_date: ({ value, fm }) => ({
      applied: true,
      fm: { end_date: value == null ? "" : String(value).trim() },
    }),
  },
};
