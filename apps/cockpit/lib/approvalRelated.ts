/**
 * Extract + enrich related-entity chips for cockpit Approvals.
 * Keeps ApprovalsList thin; mirrors RelatedChips contract.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Approval, RelatedChip } from "@/lib/types";
import { extractWikiSourceLinks } from "@/lib/wikiPaths";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Markdown wiki entity links: [Name](../entities/contacts/slug.md) */
const WIKI_ENTITY_LINK_RE =
  /\[([^\]]+)\]\((?:\.\.\/)*(?:entities\/)?(accounts|contacts|deals|projects|campaigns|territories)\/([a-z0-9][a-z0-9-]*)\.md\)/gi;

const FOLDER_TO_TYPE: Record<string, string> = {
  accounts: "account",
  contacts: "contact",
  deals: "deal",
  projects: "project",
  campaigns: "campaign",
  territories: "territory",
};

const SCOPE_TO_FOLDER: Record<string, string> = {
  account: "accounts",
  contact: "contacts",
  deal: "deals",
  project: "projects",
  campaign: "campaigns",
  territory: "territories",
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function stringList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const s = str(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function isUuid(v: string | null | undefined): v is string {
  return Boolean(v && UUID_RE.test(v));
}

function pushChip(
  out: RelatedChip[],
  seen: Set<string>,
  chip: RelatedChip,
): void {
  // Prefer identity on type+id so merge_proposal new/candidate collapse.
  const key = chip.id
    ? `${chip.type || ""}:${chip.id}`
    : `${chip.type || ""}:${chip.wiki_path || ""}:${chip.name || chip.label || ""}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(chip);
}

function parseWikiEntityLinks(text: string | null | undefined): RelatedChip[] {
  if (!text) return [];
  const out: RelatedChip[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(WIKI_ENTITY_LINK_RE)) {
    const name = m[1]?.trim();
    const folder = m[2]?.toLowerCase();
    const slug = m[3]?.toLowerCase();
    if (!folder || !slug) continue;
    const type = FOLDER_TO_TYPE[folder] || folder;
    pushChip(out, seen, {
      type,
      name: name || slug,
      wiki_path: `entities/${folder}/${slug}.md`,
    });
  }
  return out;
}

function sourceChip(wikiPath: string | null | undefined): RelatedChip | null {
  const path = str(wikiPath);
  if (!path) return null;
  const bare = path.split("#")[0] || path;
  const base = bare.split("/").pop() || bare;
  return {
    type: "source",
    name: base.replace(/\.md$/i, ""),
    wiki_path: bare,
  };
}

/**
 * Pure extract from approval row fields (no DB).
 * Names may be placeholders — enrichApprovalRelated fills real labels + DB ids.
 */
export function extractApprovalRelated(a: Approval): RelatedChip[] {
  const snap = asRecord(a.item_snapshot);
  const meta = asRecord(a.metadata);
  const snapMeta = asRecord(snap.metadata);
  const out: RelatedChip[] = [];
  const seen = new Set<string>();

  // --- merge_proposal ---
  const newContactId = str(snap.new_contact_id);
  if (isUuid(newContactId)) {
    pushChip(out, seen, {
      type: "contact",
      id: newContactId,
      name: str(snap.new_contact_name) || "new contact",
    });
  }
  const candidateEntityId = str(snap.candidate_entity_id);
  if (isUuid(candidateEntityId)) {
    // Resolved to contact/account in enrich step via search_entities.
    pushChip(out, seen, {
      type: "entity",
      id: candidateEntityId,
      name: str(snap.candidate_canonical_name) || "candidate",
    });
  }

  // --- scorecard_action (+ any snapshot with record metadata) ---
  const accountId =
    str(snapMeta.account_id) || str(snap.account_id) || str(meta.account_id);
  const contactId =
    str(snapMeta.contact_id) || str(snap.contact_id) || str(meta.contact_id);
  const campaignId =
    str(snapMeta.campaign_id) || str(snap.campaign_id) || str(meta.campaign_id);
  const recordId = str(snapMeta.record_id) || str(snap.record_id);
  const recordTable = str(snapMeta.record_table) || str(snap.record_table);

  if (isUuid(accountId)) {
    pushChip(out, seen, { type: "account", id: accountId, name: "account" });
  }
  if (isUuid(contactId)) {
    pushChip(out, seen, { type: "contact", id: contactId, name: "contact" });
  }
  if (isUuid(campaignId)) {
    pushChip(out, seen, { type: "campaign", id: campaignId, name: "campaign" });
  }
  if (
    isUuid(recordId) &&
    recordTable &&
    recordId !== accountId &&
    recordId !== contactId
  ) {
    const typ =
      FOLDER_TO_TYPE[recordTable] || recordTable.replace(/s$/, "");
    pushChip(out, seen, {
      type: typ,
      id: recordId,
      name: typ,
    });
  }

  // --- source brief / meeting (rec log Source column, RQ Source meeting(s), …) ---
  // Prefer durable metadata from sync; fall back to parsing snapshot.source.
  const briefPath =
    str(meta.brief_path) ||
    extractWikiSourceLinks(str(snap.source) || str(meta.source))
      .find((l) => l.kind === "brief")?.path ||
    null;
  const briefActivityId = str(meta.brief_activity_id);
  if (briefPath || briefActivityId) {
    const briefLabel =
      extractWikiSourceLinks(str(snap.source) || str(meta.source)).find(
        (l) => l.kind === "brief",
      )?.label || "brief";
    pushChip(out, seen, {
      type: "brief",
      id: isUuid(briefActivityId) ? briefActivityId : undefined,
      name: briefLabel === "brief" ? "brief" : briefLabel,
      wiki_path: briefPath || undefined,
    });
  } else {
    for (const link of extractWikiSourceLinks(
      str(snap.source) || str(meta.source),
    )) {
      if (link.kind === "brief") continue; // handled above
      pushChip(out, seen, {
        type: link.kind === "meeting" ? "meeting" : "source",
        name: link.label,
        wiki_path: link.path,
      });
    }
  }

  // Stage-2 RQ → source meeting(s) (sync: meeting_paths / meeting_activity_ids).
  const meetingPaths = stringList(
    meta.meeting_paths ?? snap.meeting_paths,
  );
  const meetingActivityIds = stringList(
    meta.meeting_activity_ids ?? snap.meeting_activity_ids,
  );
  const singleMeetingPath =
    str(meta.meeting_path) || str(snap.meeting_path) || null;
  const singleMeetingActId =
    str(meta.meeting_activity_id) || str(snap.meeting_activity_id) || null;
  const paths =
    meetingPaths.length > 0
      ? meetingPaths
      : singleMeetingPath
        ? [singleMeetingPath]
        : [];
  const actIds =
    meetingActivityIds.length > 0
      ? meetingActivityIds
      : singleMeetingActId
        ? [singleMeetingActId]
        : [];
  const meetingCount = Math.max(paths.length, actIds.length);
  for (let i = 0; i < meetingCount; i++) {
    const mp = paths[i] || null;
    const mid = actIds[i] || null;
    if (!mp && !mid) continue;
    const label =
      (mp && mp.split("/").pop()?.replace(/\.md$/i, "")) || "meeting";
    pushChip(out, seen, {
      type: "meeting",
      id: isUuid(mid) ? mid : undefined,
      name: label,
      wiki_path: mp || undefined,
    });
  }

  // --- wiki recommendations: entity slug ---
  const entitySlug = str(meta.entity) || str(snap.entity);
  const scope = str(meta.scope) || str(snap.scope);
  if (entitySlug) {
    const folder = scope ? SCOPE_TO_FOLDER[scope] : null;
    if (folder) {
      pushChip(out, seen, {
        type: FOLDER_TO_TYPE[folder] || "entity",
        name: entitySlug,
        wiki_path: `entities/${folder}/${entitySlug}.md`,
      });
    } else {
      pushChip(out, seen, {
        type: "entity",
        name: entitySlug,
      });
    }
  }

  // --- markdown entity links in narrative fields ---
  const textBlobs = [
    str(a.summary),
    str(a.title),
    str(snap.heard_as),
    str(snap.recommendation),
    str(snap.commitment),
  ];
  for (const t of textBlobs) {
    for (const chip of parseWikiEntityLinks(t)) {
      pushChip(out, seen, chip);
    }
  }

  // --- wiki source doc (RQ batch, commitments ledger, REC log) ---
  const src = sourceChip(a.wiki_source_path);
  if (src) pushChip(out, seen, src);

  return out;
}

async function loadNames(
  sb: SupabaseClient,
  table: "accounts" | "contacts" | "deals" | "projects" | "campaigns",
  ids: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const select = table === "contacts" ? "id,full_name" : "id,name";
  const { data, error } = await sb.from(table).select(select).in("id", ids);
  if (error) {
    console.error("approvalRelated.loadNames", table, error.message);
    return map;
  }
  for (const row of data ?? []) {
    const id = str((row as { id?: unknown }).id);
    const name =
      table === "contacts"
        ? str((row as { full_name?: unknown }).full_name)
        : str((row as { name?: unknown }).name);
    if (id && name) map.set(id, name);
  }
  return map;
}

/** Wiki entity path → CRM table + wiki_sync jsonb column (sync-cb-main stamp). */
const WIKI_PATH_RESOLVE: Record<
  string,
  {
    table: "accounts" | "contacts" | "deals" | "projects" | "campaigns";
    metaCol: "extraction_metadata" | "agent_state" | "metadata";
    type: string;
    nameCol: "name" | "full_name";
  }
> = {
  accounts: {
    table: "accounts",
    metaCol: "extraction_metadata",
    type: "account",
    nameCol: "name",
  },
  contacts: {
    table: "contacts",
    metaCol: "extraction_metadata",
    type: "contact",
    nameCol: "full_name",
  },
  deals: {
    table: "deals",
    metaCol: "agent_state",
    type: "deal",
    nameCol: "name",
  },
  projects: {
    table: "projects",
    metaCol: "agent_state",
    type: "project",
    nameCol: "name",
  },
  campaigns: {
    table: "campaigns",
    metaCol: "metadata",
    type: "campaign",
    nameCol: "name",
  },
};

const WIKI_ENTITY_PATH_RE =
  /^entities\/(accounts|contacts|deals|projects|campaigns)\/([a-z0-9][a-z0-9-]*)\.md$/i;

/** Tokens too generic to require in slug→name fallback. */
const SLUG_STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "inc",
  "llc",
  "corp",
]);

type WikiPathHit = { type: string; id: string; name: string };

/**
 * Resolve `entities/<folder>/<slug>.md` → CRM uuid so RelatedChips can open
 * EntityDrawer (wiki-path-only chips otherwise fall back to GitHub).
 */
async function resolveWikiEntityPaths(
  sb: SupabaseClient,
  paths: string[],
): Promise<Map<string, WikiPathHit>> {
  const out = new Map<string, WikiPathHit>();
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return out;

  const byFolder = new Map<string, string[]>();
  for (const p of unique) {
    const m = p.match(WIKI_ENTITY_PATH_RE);
    if (!m) continue;
    const folder = m[1].toLowerCase();
    const list = byFolder.get(folder) || [];
    list.push(p);
    byFolder.set(folder, list);
  }

  for (const [folder, folderPaths] of byFolder) {
    const cfg = WIKI_PATH_RESOLVE[folder];
    if (!cfg) continue;
    const uniq = [...new Set(folderPaths)];
    // Parallel path lookups (filter eq — safer than .or with slashes/dots).
    const pathHits = await Promise.all(
      uniq.map(async (p) => {
        const { data, error } = await sb
          .from(cfg.table)
          .select(`id,${cfg.nameCol}`)
          .filter(`${cfg.metaCol}->wiki_sync->>source_path`, "eq", p)
          .limit(1);
        if (error) {
          console.error(
            "approvalRelated.wiki_path",
            cfg.table,
            error.message,
          );
          return null;
        }
        const row = (data || [])[0] as Record<string, unknown> | undefined;
        if (!row) return null;
        const id = str(row.id);
        const name = str(row[cfg.nameCol]) || cfg.type;
        return id ? ({ path: p, type: cfg.type, id, name } as const) : null;
      }),
    );
    for (const hit of pathHits) {
      if (hit) out.set(hit.path, { type: hit.type, id: hit.id, name: hit.name });
    }

    // Fallback when wiki_sync missing (campaigns/contacts often): match slug
    // tokens against the display name. Exact ilike fails for titles like
    // "SDR #1 — Bend Oregon (Geo-Inventory)" vs slug `sdr-bend-oregon`.
    const missing = uniq.filter((p) => !out.has(p));
    const slugHits = await Promise.all(
      missing.map(async (p) => {
        const m = p.match(WIKI_ENTITY_PATH_RE);
        if (!m) return null;
        const slug = m[2].toLowerCase();
        const tokens = slug
          .split("-")
          .filter((t) => t.length > 2 && !SLUG_STOP.has(t));
        if (!tokens.length) return null;

        // Exact humanized slug first (fast path for "Jo person" style names).
        const guess = slug.replace(/-/g, " ");
        {
          const { data, error } = await sb
            .from(cfg.table)
            .select(`id,${cfg.nameCol}`)
            .ilike(cfg.nameCol, guess)
            .limit(3);
          if (!error && (data || []).length === 1) {
            const row = data![0] as Record<string, unknown>;
            const id = str(row.id);
            const name = str(row[cfg.nameCol]) || guess;
            if (id) return { path: p, type: cfg.type, id, name } as const;
          }
        }

        // Token AND: name contains each distinctive slug token.
        let q = sb.from(cfg.table).select(`id,${cfg.nameCol}`).limit(12);
        for (const t of tokens.slice(0, 5)) {
          q = q.ilike(cfg.nameCol, `%${t}%`);
        }
        const { data, error } = await q;
        if (error) {
          console.error(
            "approvalRelated.wiki_slug",
            cfg.table,
            error.message,
          );
          return null;
        }
        const scored = (data || [])
          .map((row) => {
            const id = str((row as { id?: unknown }).id);
            const name =
              str((row as Record<string, unknown>)[cfg.nameCol]) || "";
            if (!id || !name) return null;
            const norm = name.toLowerCase().replace(/[^a-z0-9]+/g, " ");
            const hit = tokens.filter((t) => norm.includes(t)).length;
            return { id, name, hit, ratio: hit / tokens.length };
          })
          .filter((r): r is NonNullable<typeof r> => Boolean(r && r.ratio >= 1));
        if (scored.length !== 1) return null;
        return {
          path: p,
          type: cfg.type,
          id: scored[0].id,
          name: scored[0].name,
        } as const;
      }),
    );
    for (const hit of slugHits) {
      if (hit) out.set(hit.path, { type: hit.type, id: hit.id, name: hit.name });
    }
  }

  return out;
}

/**
 * Resolve candidate search_entities → CRM record chips; fill display names.
 * Also resolve wiki entity paths → CRM ids so pills open EntityDrawer.
 */
export async function enrichApprovalRelated(
  sb: SupabaseClient,
  approvals: Approval[],
): Promise<Approval[]> {
  if (!approvals.length) return approvals;

  const withExtracted = approvals.map((a) => {
    const meta = asRecord(a.metadata);
    const snap = asRecord(a.item_snapshot);
    return {
      ...a,
      related: extractApprovalRelated(a),
      // Generic producer contract: metadata.external_url / metadata.user_copy.
      // sdr_x_reply snapshots already carry target_url (the post being replied
      // to) and draft_reply (the text the operator pastes) — used as fallbacks.
      external_url:
        str(meta.external_url) || str(snap.target_url) || str(snap.external_url),
      user_copy:
        str(meta.user_copy) || str(snap.draft_reply) || str(snap.user_copy),
    };
  });

  // --- sdr_x_reply: the approval's item_id IS the sdr_x_replies row — resolve
  // everything related (campaign, author contact, account, the target X post)
  // straight from it, so the card opens the EntityDrawer for each.
  const sdrReplyIds = [
    ...new Set(
      withExtracted
        .filter((a) => a.item_type === "sdr_x_reply" && isUuid(a.item_id))
        .map((a) => a.item_id),
    ),
  ];
  if (sdrReplyIds.length) {
    const { data, error } = await sb
      .from("sdr_x_replies")
      .select(
        "id,campaign_id,contact_id,account_id,target_author_handle,target_url,intent_url,status",
      )
      .in("id", sdrReplyIds);
    if (error) {
      console.error("approvalRelated.sdr_x_replies", error.message);
    } else {
      const byId = new Map(
        (data ?? []).map((r) => [String((r as { id: unknown }).id), r]),
      );
      for (const a of withExtracted) {
        if (a.item_type !== "sdr_x_reply") continue;
        const r = byId.get(String(a.item_id)) as
          | {
              campaign_id?: unknown;
              contact_id?: unknown;
              account_id?: unknown;
              target_author_handle?: unknown;
              target_url?: unknown;
              intent_url?: unknown;
              status?: unknown;
            }
          | undefined;
        if (!r) continue;
        const chips = a.related || [];
        const seen = new Set(
          chips.map((c) =>
            c.id
              ? `${c.type || ""}:${c.id}`
              : `${c.type || ""}:${c.wiki_path || ""}:${c.name || c.label || ""}`,
          ),
        );
        const campaignId = str(r.campaign_id);
        const contactId = str(r.contact_id);
        const accountId = str(r.account_id);
        const authorHandle = str(r.target_author_handle);
        const targetUrl = str(r.target_url);
        const intentUrl = str(r.intent_url);
        if (isUuid(campaignId)) {
          pushChip(chips, seen, {
            type: "campaign",
            id: campaignId,
            name: "campaign",
          });
        }
        if (isUuid(contactId)) {
          pushChip(chips, seen, {
            type: "contact",
            id: contactId,
            name: authorHandle ? `@${authorHandle}` : "author",
          });
        }
        if (isUuid(accountId)) {
          pushChip(chips, seen, {
            type: "account",
            id: accountId,
            name: "account",
          });
        }
        if (targetUrl) {
          pushChip(chips, seen, {
            type: "x_post",
            name: authorHandle ? `@${authorHandle}` : "target post",
            href: targetUrl,
          });
        }
        if (str(r.status) === "awaiting_click" && intentUrl) {
          pushChip(chips, seen, {
            type: "post",
            name: "post now (1 click)",
            href: intentUrl,
          });
        }
        a.related = chips;
      }
    }
  }

  const searchEntityIds = new Set<string>();
  const wikiEntityPaths = new Set<string>();
  for (const a of withExtracted) {
    for (const c of a.related || []) {
      if (c.type === "entity" && isUuid(c.id || null)) {
        searchEntityIds.add(String(c.id));
      }
      if (
        c.wiki_path &&
        WIKI_ENTITY_PATH_RE.test(c.wiki_path) &&
        !isUuid(c.id || null)
      ) {
        wikiEntityPaths.add(c.wiki_path);
      }
    }
  }

  const entityToRecord = new Map<
    string,
    { type: string; id: string; name: string }
  >();
  if (searchEntityIds.size) {
    const { data, error } = await sb
      .from("search_entities")
      .select("id,canonical_name,record_table,record_id,entity_type")
      .in("id", [...searchEntityIds]);
    if (error) {
      console.error("approvalRelated.search_entities", error.message);
    } else {
      for (const row of data ?? []) {
        const eid = str(row.id);
        const recordId = str(row.record_id);
        const recordTable = str(row.record_table);
        if (!eid || !recordId || !recordTable) continue;
        const type =
          FOLDER_TO_TYPE[recordTable] || recordTable.replace(/s$/, "");
        entityToRecord.set(eid, {
          type,
          id: recordId,
          name: str(row.canonical_name) || type,
        });
      }
    }
  }

  const wikiPathToRecord = await resolveWikiEntityPaths(sb, [
    ...wikiEntityPaths,
  ]);

  const accountIds = new Set<string>();
  const contactIds = new Set<string>();
  const dealIds = new Set<string>();
  const projectIds = new Set<string>();
  const campaignIds = new Set<string>();
  const briefPaths = new Set<string>();
  const briefIds = new Set<string>();

  for (const a of withExtracted) {
    const next: RelatedChip[] = [];
    const seen = new Set<string>();
    for (const c of a.related || []) {
      if (c.type === "entity" && isUuid(c.id || null)) {
        const mapped = entityToRecord.get(String(c.id));
        if (mapped) {
          pushChip(next, seen, {
            type: mapped.type,
            id: mapped.id,
            name: c.name || mapped.name,
            wiki_path: c.wiki_path,
          });
          continue;
        }
      }
      if (c.wiki_path && !isUuid(c.id || null)) {
        const hit = wikiPathToRecord.get(c.wiki_path);
        if (hit) {
          const pathSlug =
            c.wiki_path.match(/\/([^/]+)\.md$/i)?.[1]?.toLowerCase() || "";
          const chipName = (c.name || "").toLowerCase();
          // Prefer CRM display name when chip label is just the wiki slug.
          const name =
            chipName && chipName !== pathSlug && chipName !== hit.type
              ? c.name!
              : hit.name;
          pushChip(next, seen, {
            type: hit.type,
            id: hit.id,
            name,
            wiki_path: c.wiki_path,
          });
          continue;
        }
      }
      pushChip(next, seen, c);
    }
    a.related = next;

    for (const c of next) {
      if (c.type === "account" && isUuid(c.id || null)) {
        accountIds.add(String(c.id));
      }
      if (c.type === "contact" && isUuid(c.id || null)) {
        contactIds.add(String(c.id));
      }
      if (c.type === "deal" && isUuid(c.id || null)) dealIds.add(String(c.id));
      if (c.type === "project" && isUuid(c.id || null)) {
        projectIds.add(String(c.id));
      }
      if (c.type === "campaign" && isUuid(c.id || null)) {
        campaignIds.add(String(c.id));
      }
      if (
        (c.type === "brief" || c.type === "meeting") &&
        c.wiki_path
      ) {
        briefPaths.add(c.wiki_path);
      }
      if (
        (c.type === "brief" || c.type === "meeting") &&
        isUuid(c.id || null)
      ) {
        briefIds.add(String(c.id));
      }
    }
  }

  const [accountNames, contactNames, dealNames, projectNames, campaignNames] =
    await Promise.all([
      loadNames(sb, "accounts", [...accountIds]),
      loadNames(sb, "contacts", [...contactIds]),
      loadNames(sb, "deals", [...dealIds]),
      loadNames(sb, "projects", [...projectIds]),
      loadNames(sb, "campaigns", [...campaignIds]),
    ]);

  // Resolve brief/meeting activities by wiki_sync.source_path (+ id fallback).
  const briefByPath = new Map<string, { id: string; name: string }>();
  const briefById = new Map<string, { id: string; name: string; path: string | null }>();
  if (briefPaths.size || briefIds.size) {
    const { data: acts, error: actErr } = await sb
      .from("activities")
      .select("id,summary,type,metadata")
      .in("type", ["wiki_meeting_brief", "meeting_note"])
      .order("occurred_at", { ascending: false })
      .limit(400);
    if (actErr) {
      console.error("approvalRelated.briefs", actErr.message);
    } else {
      const wantPaths = briefPaths;
      const wantIds = briefIds;
      for (const row of acts || []) {
        const id = str(row.id);
        if (!id) continue;
        const md = asRecord(row.metadata);
        const sync = asRecord(md.wiki_sync);
        const path = str(sync.source_path);
        const name =
          str(row.summary) ||
          (path ? path.split("/").pop()?.replace(/\.md$/i, "") : null) ||
          "brief";
        if (path && wantPaths.has(path)) {
          briefByPath.set(path, { id, name });
        }
        if (wantIds.has(id)) {
          briefById.set(id, { id, name, path });
        }
      }
    }
  }

  for (const a of withExtracted) {
    const next: RelatedChip[] = [];
    const seen = new Set<string>();
    for (const c of a.related || []) {
      const chip = { ...c };
      if (chip.type === "brief" || chip.type === "meeting") {
        const byPath = chip.wiki_path
          ? briefByPath.get(chip.wiki_path)
          : null;
        const byId = isUuid(chip.id || null)
          ? briefById.get(String(chip.id))
          : null;
        const hit = byPath || byId;
        if (hit) {
          chip.id = hit.id;
          chip.name = hit.name;
          if (!chip.wiki_path && byId?.path) chip.wiki_path = byId.path;
        } else if (
          (chip.name === "brief" || chip.name === "meeting") &&
          chip.wiki_path
        ) {
          chip.name =
            chip.wiki_path.split("/").pop()?.replace(/\.md$/i, "") ||
            chip.name;
        }
      } else if (chip.id) {
        const n =
          (chip.type === "account" && accountNames.get(chip.id)) ||
          (chip.type === "contact" && contactNames.get(chip.id)) ||
          (chip.type === "deal" && dealNames.get(chip.id)) ||
          (chip.type === "project" && projectNames.get(chip.id)) ||
          (chip.type === "campaign" && campaignNames.get(chip.id)) ||
          null;
        if (n) chip.name = n;
      }
      if (chip.type === "entity" && !chip.id && !chip.wiki_path) continue;
      pushChip(next, seen, chip);
    }
    // Brief first — that's what the operator opens to review a rec.
    next.sort((x, y) => {
      const rank = (t?: string) =>
        t === "brief" ? 0 : t === "meeting" ? 1 : t === "source" ? 9 : 5;
      return rank(x.type) - rank(y.type);
    });
    a.related = next;
  }

  return withExtracted;
}
