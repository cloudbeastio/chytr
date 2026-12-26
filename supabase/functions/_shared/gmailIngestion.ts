import { type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { deriveAccountName, isFreeEmailDomain } from "./domainUtils.ts";
import { checkEntityNameMatch, writeMergeProposal } from "./entityResolutionHelper.ts";
import { getIntegrationSecret } from "./integrationSecret.ts";

const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const EXCHANGE_TIMEOUT_MS = 25_000;
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export async function findOrCreateCorporateAccount(
  sb: SupabaseClient,
  ownerUserId: string,
  teamId: string | null,
  domainRaw: string,
): Promise<string | null> {
  const domain = domainRaw.trim().toLowerCase();
  if (!domain) return null;
  const aname = deriveAccountName(domain);

  const { data: byDomain } = await sb
    .from("accounts")
    .select("id")
    .eq("owner_user_id", ownerUserId)
    .eq("domain", domain)
    .limit(1)
    .maybeSingle();
  if (byDomain?.id) return (byDomain as { id: string }).id;

  const { data: byName } = await sb
    .from("accounts")
    .select("id, domain")
    .eq("owner_user_id", ownerUserId)
    .eq("name", aname)
    .limit(1)
    .maybeSingle();
  if (byName?.id) {
    const row = byName as { id: string; domain: string | null };
    if (!row.domain) {
      const { error: ue } = await sb.from("accounts").update({ domain } as never).eq("id", row.id);
      if (ue) throw ue;
    }
    return row.id;
  }

  const { data: na, error: nae } = await sb
    .from("accounts")
    .insert({
      name: aname,
      domain,
      owner_user_id: ownerUserId,
      team_id: teamId,
    } as never)
    .select("id")
    .single();
  if (nae) throw nae;
  return (na as { id: string })?.id ?? null;
}

export async function findOrCreatePersonalAccount(
  sb: SupabaseClient,
  ownerUserId: string,
  teamId: string | null,
): Promise<string | null> {
  const { data: pa, error: pae } = await sb
    .from("accounts")
    .select("id")
    .eq("name", "Personal")
    .eq("owner_user_id", ownerUserId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (pae) throw pae;
  if (pa?.id) return (pa as { id: string }).id;

  const { data: npa, error: npae } = await sb
    .from("accounts")
    .insert({
      name: "Personal",
      owner_user_id: ownerUserId,
      team_id: teamId,
    } as never)
    .select("id")
    .single();
  if (npae) throw npae;
  return (npa as { id: string })?.id ?? null;
}

export type IngestionGmailJob = {
  v?: number;
  ingestion_source: string;
  user_id: string;
  connection_id: string;
  account_email?: string | null;
  surface: string;
  job_type: string;
  resource_id: string;
};

type GmailHeader = { name?: string; value?: string };

type GmailPart = {
  mimeType?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
  filename?: string;
};

type GmailMessage = {
  id?: string;
  payload?: { headers?: GmailHeader[]; parts?: GmailPart[]; body?: { data?: string } };
};

type GmailThread = { id?: string; historyId?: string; messages?: GmailMessage[]; snippet?: string };

export async function exchangeGoogleAccessFromRefresh(
  refresh: string,
  clientId: string,
  clientSecret: string,
  signal: AbortSignal,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: clientId,
    client_secret: clientSecret,
  });
  const tr = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal,
  });
  if (!tr.ok) {
    const t = await tr.text();
    throw new Error(`token_refresh ${tr.status}: ${t.slice(0, 400)}`);
  }
  const j = await tr.json() as { access_token?: string };
  if (!j.access_token) throw new Error("token_response_missing_access");
  return j.access_token;
}

function b64ToUtf8(data: string): string {
  const pad = data.length % 4 === 0 ? "" : "=".repeat(4 - (data.length % 4));
  const t = (data + pad).replace(/-/g, "+").replace(/_/g, "/");
  try {
    return decodeURIComponent(escape(atob(t)));
  } catch {
    return atob(t);
  }
}

function getHeader(
  headers: GmailHeader[] | undefined,
  name: string,
): string {
  if (!headers) return "";
  const l = name.toLowerCase();
  for (const h of headers) {
    if (String(h.name ?? "").toLowerCase() === l) {
      return String(h.value ?? "");
    }
  }
  return "";
}

function collectTextParts(part: GmailPart | undefined, out: string[]): void {
  if (!part) return;
  if (part.mimeType === "text/plain" && part.body?.data) {
    out.push(b64ToUtf8(part.body.data));
    return;
  }
  if (Array.isArray(part.parts)) {
    for (const p of part.parts) {
      collectTextParts(p, out);
    }
  } else if (part.body?.data && (part.mimeType || "").indexOf("text/") === 0) {
    out.push(b64ToUtf8(part.body.data));
  }
}

function extractTextFromMessage(m: GmailMessage | undefined): string {
  if (!m?.payload) return "";
  const p = m.payload;
  if (p.body?.data) {
    if ((p as GmailPart).mimeType === "text/plain") {
      return b64ToUtf8(p.body.data);
    }
  }
  const out: string[] = [];
  collectTextParts(
    p as unknown as GmailPart,
    out,
  );
  return out.join("\n\n").trim();
}

function parseEmailList(raw: string): { email: string; name: string }[] {
  if (!raw || !raw.trim()) return [];
  const results: { email: string; name: string }[] = [];
  const seen = new Set<string>();
  const parts = raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const addrMatch = trimmed.match(/<([^<>]+@[^<>]+)>/);
    let email: string;
    let displayName: string;
    if (addrMatch) {
      email = addrMatch[1]!.trim().toLowerCase();
      displayName = trimmed.slice(0, addrMatch.index).replace(/^["'\s]+|["'\s]+$/g, "").trim();
    } else {
      const bare = trimmed.match(/([^\s<>,]+@[^\s<>,]+)/);
      if (!bare) continue;
      email = bare[1]!.trim().toLowerCase();
      displayName = "";
    }
    if (seen.has(email)) continue;
    seen.add(email);
    const name = displayName || email.split("@")[0] || email;
    results.push({ email, name });
  }
  return results;
}

export async function upgradeEmailAsName(
  sb: SupabaseClient,
  contactId: string,
  betterName: string,
): Promise<void> {
  const { data: c } = await sb
    .from("contacts")
    .select("full_name, field_provenance")
    .eq("id", contactId)
    .maybeSingle();
  if (!c) return;
  const cur = String((c as { full_name: string | null }).full_name ?? "");
  if (!cur.includes("@")) return;
  const prov = (c as { field_provenance: Record<string, unknown> | null }).field_provenance ?? {};
  if ((prov as Record<string, { source?: string }>).full_name?.source === "user") return;
  await sb
    .from("contacts")
    .update({ full_name: betterName } as never)
    .eq("id", contactId);
}

function firstLineSubject(raw: string): string {
  const t = (raw || "").split("\n")[0]?.trim() || "";
  if (t.toLowerCase().startsWith("re:") || t.toLowerCase().startsWith("fwd:")) {
    return t.replace(/^(re:|fwd:)\s*/i, "").trim() || t;
  }
  return t || "Email";
}

/**
 * Fetches a Gmail thread, normalizes to `activities` + `contacts` + `email_contact_bridges`.
 * RAG index runs via v2 activity triggers, not this module.
 */
export async function processGmailIngestionJob(
  sb: SupabaseClient,
  job: IngestionGmailJob,
): Promise<void> {
  const { data: rtoken, error: re } = await sb.rpc("integration_get_google_refresh", {
    p_connection_id: job.connection_id,
  });
  if (re) throw re;
  if (typeof rtoken !== "string" || rtoken.length === 0) {
    throw new Error("connection_revoked_or_no_refresh");
  }
  const clientId = ((await getIntegrationSecret(sb, "google", "client_id")) ?? "").trim();
  const clientSecret = ((await getIntegrationSecret(sb, "google", "client_secret")) ?? "").trim();
  if (!clientId || !clientSecret) throw new Error("missing_google_oauth");
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), EXCHANGE_TIMEOUT_MS);
  let access: string;
  try {
    access = await exchangeGoogleAccessFromRefresh(rtoken, clientId, clientSecret, ac.signal);
  } finally {
    clearTimeout(t);
  }

  const ac2 = new AbortController();
  const t2 = setTimeout(() => ac2.abort(), EXCHANGE_TIMEOUT_MS);
  let th: GmailThread;
  try {
    const gurl = `${GMAIL_BASE}/threads/${encodeURIComponent(
      job.resource_id,
    )}?format=full`;
    const gr = await fetch(gurl, {
      headers: { Authorization: `Bearer ${access}` },
      signal: ac2.signal,
    });
    if (!gr.ok) {
      const gtxt = await gr.text();
      throw new Error(`gmail_thread ${gr.status} ${gtxt.slice(0, 400)}`);
    }
    th = (await gr.json()) as GmailThread;
  } finally {
    clearTimeout(t2);
  }
  if (!th.messages || th.messages.length === 0) {
    throw new Error("gmail_thread_empty");
  }
  const last = th.messages[th.messages.length - 1];
  const pl = last?.payload;
  const headers = (pl as { headers?: GmailHeader[] } | undefined)?.headers;
  const subject = getHeader(headers, "Subject") || firstLineSubject(th.snippet ?? "");
  const fromH = getHeader(headers, "From");
  const toH = getHeader(headers, "To");
  const dateH = getHeader(headers, "Date");
  const bodyText = extractTextFromMessage(last) || th.snippet || "";
  const rawPayload = {
    thread_id: th.id,
    message_ids: (th.messages || []).map((m) => m.id).filter(Boolean),
    last_message_id: last?.id,
    from: fromH,
    to: toH,
  };

  const { data: prof, error: pe } = await sb
    .from("user_profiles")
    .select("team_id")
    .eq("user_id", job.user_id)
    .maybeSingle();
  if (pe) throw pe;
  const teamId = (prof as { team_id?: string } | null)?.team_id ?? null;
  const me = (job.account_email ?? "").toLowerCase().trim();

  const { data: existing, error: ge } = await sb
    .from("activities")
    .select("id")
    .eq("source", "gmail")
    .eq("source_id", job.resource_id)
    .maybeSingle();
  if (ge) throw ge;

  const actRow = {
    type: "gmail_thread",
    source: "gmail",
    source_id: job.resource_id,
    occurred_at: (() => {
      if (dateH) {
        const p = Date.parse(dateH);
        if (!Number.isNaN(p)) {
          return new Date(p).toISOString();
        }
      }
      return new Date().toISOString();
    })(),
    summary: subject.slice(0, 2000),
    content: bodyText ? bodyText.slice(0, 50000) : null,
    raw_payload: rawPayload,
    owner_user_id: job.user_id,
    team_id: teamId,
  };

  let actId: string;
  if (existing?.id) {
    const eid = (existing as { id: string }).id;
    const { data: u, error: ue } = await sb
      .from("activities")
      .update({
        type: "gmail_thread",
        source: "gmail",
        source_id: job.resource_id,
        occurred_at: actRow.occurred_at,
        summary: actRow.summary,
        content: actRow.content,
        raw_payload: actRow.raw_payload,
        owner_user_id: job.user_id,
        team_id: teamId,
      })
      .eq("id", eid)
      .select("id")
      .single();
    if (ue) throw ue;
    actId = (u as { id: string }).id;
  } else {
    const { data: ins, error: ie } = await sb
      .from("activities")
      .insert(actRow)
      .select("id")
      .single();
    if (ie) throw ie;
    actId = (ins as { id: string }).id;
  }

  const addrPool = [fromH, toH].map(parseEmailList).flat();
  for (const a of addrPool) {
    if (me && a.email === me) continue;
    const domain = a.email.split("@")[1] ?? "";
    const isFree = isFreeEmailDomain(domain);
    let accountId: string | null = null;
    if (domain && !isFree) {
      accountId = await findOrCreateCorporateAccount(sb, job.user_id, teamId, domain);
    } else {
      accountId = await findOrCreatePersonalAccount(sb, job.user_id, teamId);
    }
    const { data: cRow, error: cce } = await sb
      .from("contacts")
      .select("id")
      .ilike("email", a.email)
      .eq("owner_user_id", job.user_id)
      .limit(1)
      .maybeSingle();
    if (cce) throw cce;
    let cId: string;
    if (cRow?.id) {
      cId = (cRow as { id: string }).id;
      if (a.name && !a.name.includes("@")) {
        await upgradeEmailAsName(sb, cId, a.name);
      }
    } else {
      const { data: cIns, error: cie } = await sb
        .from("contacts")
        .insert({
          email: a.email,
          full_name: a.name,
          account_id: accountId,
          owner_user_id: job.user_id,
          team_id: teamId,
        } as never)
        .select("id")
        .single();
      if (cie) throw cie;
      cId = (cIns as { id: string }).id;

      // Check for fuzzy entity name match → write merge_proposal for human review
      if (a.name && !a.name.includes("@")) {
        const candidate = await checkEntityNameMatch(sb, a.name, job.user_id, cId);
        if (candidate) {
          await writeMergeProposal(sb, {
            newContactId: cId,
            newContactEmail: a.email,
            newContactName: a.name,
            candidateEntityId: candidate.id,
            candidateCanonicalName: candidate.canonical_name,
            similarity: candidate.similarity,
            ownerUserId: job.user_id,
          });
        }
      }
    }
    const { error: be } = await sb
      .from("email_contact_bridges")
      .upsert(
        { email_activity_id: actId, contact_id: cId, owner_user_id: job.user_id, team_id: teamId } as never,
        { onConflict: "email_activity_id,contact_id" },
      );
    if (be) throw be;
  }
  try {
    const { runIngestionOrchestrator } = await import("./ingestionOrchestrator.ts");
    await runIngestionOrchestrator(sb, actId);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "orchestrator_gmail_fail", activity_id: actId, error: m }));
  }

  try {
    const { tryMarkBookedFromGmailReplyActivity } = await import("./sdrCampaignMemberStatus.ts");
    const { data: actRow, error: ae } = await sb
      .from("activities")
      .select("type, content, raw_payload")
      .eq("id", actId)
      .maybeSingle();
    if (ae) throw ae;
    if (actRow) {
      const r = await tryMarkBookedFromGmailReplyActivity(sb, {
        activityId: actId,
        ownerUserId: job.user_id,
        activityType: String((actRow as { type?: string }).type ?? ""),
        content: (actRow as { content?: string | null }).content ?? null,
        rawPayload: ((actRow as { raw_payload?: Record<string, unknown> }).raw_payload ?? null),
      });
      if (r.members_updated > 0) {
        console.log(
          JSON.stringify({
            evt: "sdr_gmail_reply_booking",
            activity_id: actId,
            members_updated: r.members_updated,
          }),
        );
      }
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "sdr_gmail_reply_booking_fail", activity_id: actId, error: m }));
  }
}
