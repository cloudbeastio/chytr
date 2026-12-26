/**
 * T####### — account web_enrich identity + geo guard.
 * Pure. handleWebEnrich must not write website/industry/summary when this rejects.
 * Name normalize reuses sdr_normalize_account_name (sdrMemberDedupe).
 */

import { hasCentralOregonEvidence, normalizeAccountName, normalizeDomain } from "./sdrMemberDedupe.ts";

export const GEO_INVENTORY_QUERY_SUFFIX = "Bend Oregon Central Oregon";

const HIGH_WEBSITE_PROVENANCE = new Set(["user", "extracted-high"]);
const NAME_STOPWORDS = new Set(["and", "the", "of"]);

export type WebEnrichRejectReason = "domain_mismatch" | "name_token_mismatch" | "geo_mismatch";

export type ExaWebRejected = {
  website: string | null;
  matched_domain: string | null;
  hq_location: string | null;
  reason: WebEnrichRejectReason;
  at: string;
};

export type WebEnrichDecision = {
  accept: boolean;
  event: "web_enrich_domain_mismatch" | "web_enrich_geo_mismatch" | null;
  reason: WebEnrichRejectReason | null;
  rejected: ExaWebRejected | null;
};

export type WebEnrichGuardInput = {
  accountName: string | null;
  accountDomain: string | null;
  accountWebsite: string | null;
  websiteProvenance: string | null;
  extractedWebsite: string | null;
  matchedDomain: string | null;
  hqLocation: string | null;
  pageTitle: string | null;
  snippetText: string;
  geoRequired: boolean;
  nowIso: string;
};

function reject(reason: WebEnrichRejectReason, input: WebEnrichGuardInput): WebEnrichDecision {
  return {
    accept: false,
    event: reason === "geo_mismatch" ? "web_enrich_geo_mismatch" : "web_enrich_domain_mismatch",
    reason,
    rejected: {
      website: input.extractedWebsite ?? null,
      matched_domain: input.matchedDomain ?? null,
      hq_location: input.hqLocation ?? null,
      reason,
      at: input.nowIso,
    },
  };
}

const ACCEPT: WebEnrichDecision = {
  accept: true,
  event: null,
  reason: null,
  rejected: null,
};

function anchorRoots(input: WebEnrichGuardInput): string[] {
  const roots: string[] = [];
  const domain = normalizeDomain(input.accountDomain);
  if (domain) roots.push(domain);
  const prov = input.websiteProvenance ?? "";
  if (HIGH_WEBSITE_PROVENANCE.has(prov)) {
    const website = normalizeDomain(input.accountWebsite);
    if (website && !roots.includes(website)) roots.push(website);
  }
  return roots;
}

/** Tokens of the normalized account name. Used when the account has no domain anchor. */
export function accountNameTokens(name: string | null | undefined): string[] {
  return normalizeAccountName(name)
    .split(" ")
    .filter((t) => t.length > 0 && !NAME_STOPWORDS.has(t));
}

/**
 * Every name token must show up in the candidate domain or the page title.
 * "Logic20/20" → logic20 + 20, both inside logic2020.
 */
export function nameTokensMatchCandidate(
  name: string | null | undefined,
  domainOrUrl: string | null | undefined,
  title: string | null | undefined,
): boolean {
  const tokens = accountNameTokens(name);
  if (tokens.length === 0) return false;
  const dom = (normalizeDomain(domainOrUrl) ?? "").replace(/[^a-z0-9]/g, "");
  const titleNorm = normalizeAccountName(title);
  const titleWords = new Set(titleNorm.split(" ").filter(Boolean));
  const titleSquash = titleNorm.replace(/ /g, "");
  return tokens.every((t) => dom.includes(t) || titleWords.has(t) || titleSquash.includes(t));
}

/**
 * Decide whether Exa/Grok account fields may be written.
 * Domain anchor (accounts.domain, plus website when user/extracted-high) wins.
 * No anchor → name-token match against the candidate domain/title.
 * geo-inventory → hq_location must evidence Central Oregon, else the snippet/url.
 */
export function decideAccountWebEnrich(input: WebEnrichGuardInput): WebEnrichDecision {
  const websiteRoot = normalizeDomain(input.extractedWebsite);
  const matchedRoot = normalizeDomain(input.matchedDomain);
  if (websiteRoot && matchedRoot && websiteRoot !== matchedRoot) {
    return reject("domain_mismatch", input);
  }
  const candidate = websiteRoot ?? matchedRoot;
  const anchors = anchorRoots(input);
  if (anchors.length > 0) {
    if (!candidate || anchors.some((a) => a !== candidate)) {
      return reject("domain_mismatch", input);
    }
  } else {
    const candidateHost = input.extractedWebsite ?? input.matchedDomain;
    if (!nameTokensMatchCandidate(input.accountName, candidateHost, input.pageTitle)) {
      return reject("name_token_mismatch", input);
    }
  }

  if (input.geoRequired) {
    const hq = (input.hqLocation ?? "").trim();
    if (hq) {
      if (!hasCentralOregonEvidence(hq)) return reject("geo_mismatch", input);
    } else {
      const blob = [
        input.snippetText,
        input.extractedWebsite,
        input.matchedDomain,
        input.accountDomain,
        input.accountName,
        input.pageTitle,
      ]
        .filter((x) => x != null && String(x).trim() !== "")
        .join(" ");
      if (!hasCentralOregonEvidence(blob)) return reject("geo_mismatch", input);
    }
  }

  return ACCEPT;
}
