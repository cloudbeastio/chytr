/**
 * T####### — SDR member-add pre-insert dedupe.
 * T####### — product/platform reject, owner-wide reuse, geo-inventory evidence.
 * Twin of public.sdr_normalize_account_name / sdr_normalize_domain /
 * sdr_is_product_platform / sdr_has_central_oregon_evidence /
 * sdr_geo_name_domain_ok / sdr_member_add_dedupe_check.
 * Keep lists and hit rules in lockstep with
 * supabase/migrations/(earlier migration) and
 * supabase/migrations/(earlier migration).
 */

export const SDR_LEGAL_SUFFIXES = [
  "llc",
  "inc",
  "incorporated",
  "corp",
  "corporation",
  "co",
  "ltd",
  "limited",
  "pllc",
  "pc",
  "llp",
  "lp",
  "plc",
] as const;

/** Longest first. Closed list — do not invent extra descriptors at runtime. */
export const SDR_TRAILING_DESCRIPTORS = [
  "and specialty center",
  "specialty center",
  "and gutters",
  "and excavation",
  "property management",
] as const;

const COMPOUND_TLDS = new Set(["com", "co", "org", "net", "gov", "ac"]);

export type SdrDedupeVerdict =
  | "new"
  | "reuse"
  | "skip_existing_member"
  | "uncertain"
  | "skipped_sibling_campaign"
  | "reject";

export type SdrDedupeMatchedOn = "name" | "domain" | "name+domain";

export type SdrDedupeAccount = {
  id: string;
  name: string | null;
  domain: string | null;
  canonical_account_id?: string | null;
};

export type SdrDedupeMember = {
  id: string;
  account_id: string | null;
  contact_account_id?: string | null;
  member_status: string | null;
  dq_reason?: string | null;
  suppress_kind?: string | null;
};

export type SdrDedupeHit = {
  account_id: string;
  account_name: string | null;
  account_domain: string | null;
  matched_on: SdrDedupeMatchedOn;
  member_id: string | null;
  member_status: string | null;
  dq_reason: string | null;
  suppressed: boolean;
};

export type SdrDedupeResult = {
  verdict: SdrDedupeVerdict;
  matched_on: SdrDedupeMatchedOn | null;
  account_id: string | null;
  account_name: string | null;
  account_domain: string | null;
  member_id: string | null;
  member_status: string | null;
  dq_reason: string | null;
  suppressed: boolean;
  hits: SdrDedupeHit[];
  /** T####### — set on skipped_sibling_campaign: the sibling campaign holding the account. */
  sibling_campaign_id?: string | null;
  /** T####### — product_platform | geo_mismatch | domain_mismatch | source_url_domain_mismatch | existing_account */
  reason?: string | null;
};

export function normalizeAccountName(name: string | null | undefined): string {
  if (name == null) return "";
  let v = String(name).toLowerCase().replace(/&/g, " and ");
  v = v.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  let prev = "";
  while (v !== prev) {
    prev = v;
    for (const suffix of SDR_LEGAL_SUFFIXES) {
      const re = new RegExp(`(?:^| )${suffix}$`);
      if (re.test(v)) v = v.replace(re, "").trim();
    }
    for (const phrase of SDR_TRAILING_DESCRIPTORS) {
      if (v === phrase) {
        v = "";
        break;
      }
      if (v.endsWith(` ${phrase}`)) {
        v = v.slice(0, v.length - phrase.length - 1).trim();
      }
    }
  }
  return v;
}

export function normalizeDomain(domain: string | null | undefined): string | null {
  if (domain == null) return null;
  let v = String(domain).trim().toLowerCase();
  if (!v) return null;
  v = v.replace(/^https?:\/\//, "");
  v = v.split("/")[0] ?? v;
  v = v.replace(/^www\./, "");
  v = v.replace(/^\.+|\.+$/g, "");
  if (!v) return null;
  const parts = v.split(".").filter(Boolean);
  if (parts.length < 2) return v;
  const last = parts[parts.length - 1];
  const second = parts[parts.length - 2];
  if (
    parts.length >= 3 &&
    last.length === 2 &&
    COMPOUND_TLDS.has(second)
  ) {
    return `${parts[parts.length - 3]}.${second}.${last}`;
  }
  return `${second}.${last}`;
}

export function matchedOn(
  candName: string,
  candDomain: string | null,
  existName: string | null,
  existDomain: string | null,
): SdrDedupeMatchedOn | null {
  const nName = normalizeAccountName(existName);
  const nDomain = normalizeDomain(existDomain);
  const nameHit = candName.length > 0 && nName.length > 0 && candName === nName;
  const domainHit = candDomain != null && nDomain != null && candDomain === nDomain;
  if (nameHit && domainHit) return "name+domain";
  if (nameHit) return "name";
  if (domainHit) return "domain";
  return null;
}

function canonicalId(a: SdrDedupeAccount): string {
  return a.canonical_account_id && a.canonical_account_id.length > 0
    ? a.canonical_account_id
    : a.id;
}

function memberCoversAccount(m: SdrDedupeMember, accountId: string): boolean {
  return m.account_id === accountId || m.contact_account_id === accountId;
}

function isSuppressed(m: SdrDedupeMember | undefined): boolean {
  if (!m) return false;
  if (m.member_status === "disqualified") return true;
  if (m.suppress_kind != null && String(m.suppress_kind).trim() !== "") return true;
  if (m.dq_reason != null && String(m.dq_reason).trim() !== "") return true;
  return false;
}

export function evaluateMemberAddDedupe(opts: {
  candidateName: string | null | undefined;
  candidateDomain: string | null | undefined;
  accounts: SdrDedupeAccount[];
  members: SdrDedupeMember[];
}): SdrDedupeResult {
  const candName = normalizeAccountName(opts.candidateName);
  const candDomain = normalizeDomain(opts.candidateDomain);
  const hits: SdrDedupeHit[] = [];
  const seen = new Set<string>();

  for (const acct of opts.accounts) {
    const how = matchedOn(candName, candDomain, acct.name, acct.domain);
    if (!how) continue;
    const key = canonicalId(acct);
    if (seen.has(key)) continue;
    seen.add(key);
    const member = opts.members.find((m) =>
      memberCoversAccount(m, acct.id) || memberCoversAccount(m, key),
    );
    hits.push({
      account_id: acct.id,
      account_name: acct.name,
      account_domain: acct.domain,
      matched_on: how,
      member_id: member?.id ?? null,
      member_status: member?.member_status ?? null,
      dq_reason: member?.dq_reason ?? null,
      suppressed: isSuppressed(member),
    });
  }

  const empty: SdrDedupeResult = {
    verdict: "new",
    matched_on: null,
    account_id: null,
    account_name: null,
    account_domain: null,
    member_id: null,
    member_status: null,
    dq_reason: null,
    suppressed: false,
    hits,
  };

  if (hits.length === 0) return empty;
  if (hits.length > 1) {
    const withMember = hits.filter((h) => h.member_id);
    if (withMember.length === 1 && hits.every((h) => h.member_id === withMember[0].member_id || !h.member_id)) {
      // twins of one campaign member — skip, don't uncertain
      const h = withMember[0];
      return {
        verdict: "skip_existing_member",
        matched_on: h.matched_on,
        account_id: h.account_id,
        account_name: h.account_name,
        account_domain: h.account_domain,
        member_id: h.member_id,
        member_status: h.member_status,
        dq_reason: h.dq_reason,
        suppressed: h.suppressed,
        hits,
      };
    }
    const allSameMember = withMember.length > 1 &&
      withMember.every((h) => h.member_id === withMember[0].member_id);
    if (allSameMember) {
      const h = withMember[0];
      return {
        verdict: "skip_existing_member",
        matched_on: h.matched_on,
        account_id: h.account_id,
        account_name: h.account_name,
        account_domain: h.account_domain,
        member_id: h.member_id,
        member_status: h.member_status,
        dq_reason: h.dq_reason,
        suppressed: h.suppressed,
        hits,
      };
    }
    if (withMember.length >= 1) {
      const h = withMember[0];
      return {
        verdict: "skip_existing_member",
        matched_on: h.matched_on,
        account_id: h.account_id,
        account_name: h.account_name,
        account_domain: h.account_domain,
        member_id: h.member_id,
        member_status: h.member_status,
        dq_reason: h.dq_reason,
        suppressed: h.suppressed,
        hits,
      };
    }
    return { ...empty, verdict: "uncertain", hits };
  }

  const h = hits[0];
  if (h.member_id) {
    return {
      verdict: "skip_existing_member",
      matched_on: h.matched_on,
      account_id: h.account_id,
      account_name: h.account_name,
      account_domain: h.account_domain,
      member_id: h.member_id,
      member_status: h.member_status,
      dq_reason: h.dq_reason,
      suppressed: h.suppressed,
      hits,
    };
  }
  return {
    verdict: "reuse",
    matched_on: h.matched_on,
    account_id: h.account_id,
    account_name: h.account_name,
    account_domain: h.account_domain,
    member_id: null,
    member_status: null,
    dq_reason: null,
    suppressed: false,
    hits,
  };
}

// The 2026-10-05 Bend regression fixture (seven real prospect name/domain pairs) lives in
// tests/sdr-member-dedupe.test.mjs, not here: this file ships in the OSS export (T#######).

/** Squashed normalized names. Twin of sdr_is_product_platform in the T####### migration. */
export const SDR_PRODUCT_PLATFORM_NAMES = [
  "trailhead",
  "appexchange",
  "chorus",
  "salesforce",
  "slack",
  "tableau",
  "mulesoft",
  "hubspot",
  "zoominfo",
  "apollo",
  "apolloio",
  "drift",
  "qualified",
  "metadata",
  "metadataio",
  "fullcast",
  "getaccept",
  "gong",
  "outreach",
  "salesloft",
  "6sense",
  "clari",
] as const;

/** Registrable roots. Subdomains collapse via normalizeDomain (trailhead.salesforce.com → salesforce.com). */
export const SDR_PRODUCT_PLATFORM_DOMAINS = [
  "salesforce.com",
  "trailhead.com",
  "appexchange.com",
  "zoominfo.com",
  "apollo.io",
  "drift.com",
  "qualified.com",
  "metadata.io",
  "fullcast.com",
  "fullcast.io",
  "getaccept.com",
  "gong.io",
  "outreach.io",
  "salesloft.com",
  "6sense.com",
  "clari.com",
  "hubspot.com",
  "slack.com",
  "tableau.com",
  "mulesoft.com",
  "chorus.ai",
] as const;

const PRODUCT_NAMES = new Set<string>(SDR_PRODUCT_PLATFORM_NAMES);
const PRODUCT_DOMAINS = new Set<string>(SDR_PRODUCT_PLATFORM_DOMAINS);

/** Generic tokens dropped before the geo-inventory name↔domain check. */
const GEO_GENERIC_TOKENS = new Set([
  "restaurant",
  "kitchen",
  "shop",
  "bar",
  "pub",
  "company",
  "group",
  "brewing",
  "brewery",
  "grill",
  "cafe",
  "coffee",
  "the",
  "and",
]);

const CENTRAL_OREGON_PHRASES = ["la pine", "central oregon", "crook county", "jefferson county"];
const CENTRAL_OREGON_WORDS = [
  "bend",
  "redmond",
  "sisters",
  "sunriver",
  "lapine",
  "prineville",
  "madras",
  "tumalo",
  "terrebonne",
  "deschutes",
];

export function isProductPlatform(
  name: string | null | undefined,
  domainOrUrl: string | null | undefined,
): boolean {
  const squash = normalizeAccountName(name).replace(/ /g, "");
  if (squash && PRODUCT_NAMES.has(squash)) return true;
  if (domainOrUrl && /\/products(\/|$)/i.test(domainOrUrl)) return true;
  const root = normalizeDomain(domainOrUrl);
  if (root && PRODUCT_DOMAINS.has(root)) return true;
  return false;
}

/**
 * Bend / Central Oregon evidence.
 * Word boundaries on prose, plus a domain-label suffix so samplesite.com counts
 * and bending.com does not.
 */
export function hasCentralOregonEvidence(text: string | null | undefined): boolean {
  if (text == null || String(text).trim() === "") return false;
  const v = String(text).toLowerCase();
  if (CENTRAL_OREGON_PHRASES.some((p) => v.includes(p))) return true;
  if (CENTRAL_OREGON_WORDS.some((w) => new RegExp(`\\b${w}\\b`, "i").test(v))) return true;
  const host = v.replace(/^https?:\/\//, "").split("/")[0]?.replace(/^www\./, "") ?? "";
  const label = host.split(".")[0] ?? "";
  return CENTRAL_OREGON_WORDS.some((w) => label === w || label.endsWith(w));
}

/** Every significant name token must occur in the registrable domain. */
export function geoNameDomainOk(
  name: string | null | undefined,
  domain: string | null | undefined,
): boolean {
  const tokens = normalizeAccountName(name).split(" ").filter(Boolean);
  const dom = (normalizeDomain(domain) ?? "").replace(/[^a-z0-9]/g, "");
  if (!dom) return false;
  const significant = tokens.filter((t) => t.length >= 4 && !GEO_GENERIC_TOKENS.has(t));
  if (significant.length > 0) return significant.every((t) => dom.includes(t));
  const short = tokens.filter((t) => t.length >= 2);
  if (short.length === 0) return false;
  return short.some((t) => dom.includes(t));
}

function rejectCandidate(reason: string, base?: Partial<SdrDedupeResult>): SdrDedupeResult {
  return {
    verdict: "reject",
    reason,
    matched_on: base?.matched_on ?? null,
    account_id: base?.account_id ?? null,
    account_name: base?.account_name ?? null,
    account_domain: base?.account_domain ?? null,
    member_id: base?.member_id ?? null,
    member_status: base?.member_status ?? null,
    dq_reason: base?.dq_reason ?? null,
    suppressed: base?.suppressed ?? false,
    hits: base?.hits ?? [],
  };
}

/**
 * T####### pick guard. Twin of sdr_member_add_dedupe_check after the
 * 20261012164500 migration. Self account id is excluded so "this row"
 * is not a duplicate of itself. Name↔domain heuristic runs only for a
 * not-yet-minted candidate (no candidateAccountId) on geo-inventory.
 */
export function evaluateSdrCandidate(opts: {
  candidateName: string | null | undefined;
  candidateDomain: string | null | undefined;
  candidateAccountId?: string | null;
  sourceUrl?: string | null;
  evidence?: string | null;
  geoMode?: string | null;
  accounts: SdrDedupeAccount[];
  members: SdrDedupeMember[];
}): SdrDedupeResult {
  if (
    isProductPlatform(opts.candidateName, opts.candidateDomain) ||
    isProductPlatform(opts.candidateName, opts.sourceUrl)
  ) {
    return rejectCandidate("product_platform");
  }

  const domain = normalizeDomain(opts.candidateDomain);
  const sourceUrl = opts.sourceUrl != null ? String(opts.sourceUrl).trim() : "";
  if (sourceUrl) {
    const urlRoot = normalizeDomain(sourceUrl);
    if (!domain || !urlRoot || domain !== urlRoot) {
      return rejectCandidate("source_url_domain_mismatch");
    }
  }

  const accounts = opts.candidateAccountId
    ? opts.accounts.filter((a) => a.id !== opts.candidateAccountId)
    : opts.accounts;
  const dedupe = evaluateMemberAddDedupe({
    candidateName: opts.candidateName,
    candidateDomain: opts.candidateDomain,
    accounts,
    members: opts.members,
  });
  const withReason: SdrDedupeResult = {
    ...dedupe,
    reason: dedupe.verdict === "reuse" ? "existing_account" : null,
  };
  if (withReason.verdict === "skip_existing_member" || withReason.verdict === "uncertain") {
    return withReason;
  }

  if (opts.geoMode === "geo-inventory") {
    if (!opts.candidateAccountId && withReason.verdict === "new") {
      if (!geoNameDomainOk(opts.candidateName, opts.candidateDomain)) {
        return rejectCandidate("domain_mismatch");
      }
    }
    const evidence = [opts.candidateName, opts.candidateDomain, opts.sourceUrl, opts.evidence]
      .filter((x) => x != null && String(x).trim() !== "")
      .join(" ");
    if (!hasCentralOregonEvidence(evidence)) {
      return rejectCandidate("geo_mismatch", withReason);
    }
  }

  return withReason;
}

/**
 * T####### — twin of the sibling-campaign block in sdr_member_add_dedupe_check.
 * `siblingMembers` are campaign_members rows on the candidate campaign's
 * metadata.sdr.sibling_campaign_ids; `candidateAccountIds` is the candidate
 * account plus any owner-wide name/domain twins. Opt-in bypasses.
 */
export function evaluateSiblingCampaignBlock(opts: {
  candidateAccountIds: string[];
  siblingMembers: Array<{
    id: string;
    campaign_id: string;
    account_id: string | null;
    member_status?: string | null;
  }>;
  dualMembershipOptIn?: boolean;
}): SdrDedupeResult | null {
  if (opts.dualMembershipOptIn === true) return null;
  const ids = new Set(opts.candidateAccountIds);
  const hit = opts.siblingMembers.find((m) => m.account_id != null && ids.has(m.account_id));
  if (!hit) return null;
  return {
    verdict: "skipped_sibling_campaign",
    reason: "sibling_campaign_member",
    matched_on: null,
    account_id: hit.account_id,
    account_name: null,
    account_domain: null,
    member_id: hit.id,
    member_status: hit.member_status ?? null,
    sibling_campaign_id: hit.campaign_id,
    dq_reason: null,
    suppressed: false,
    hits: [],
  };
}
