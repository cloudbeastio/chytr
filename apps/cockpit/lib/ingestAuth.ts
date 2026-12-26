/**
 * Auth decision for POST /api/v1/ingest (T#######). Pure + dependency-injected so
 * tests/cockpit-ingest-auth.test.mjs can cover it without a DB.
 *
 * The ONLY accepted credential is a PAT (`cbpat_…`) resolved via `resolve_pat_token`
 * (scopes already re-checked at resolve time, T#######) that carries `agent_logs:write`.
 * A PAT without the scope, revoked/expired/unknown/malformed -> rejected.
 *
 * The static shared-secret fallback (COCKPIT_INGEST_API_KEY) was REMOVED (T#######, OSS
 * publish blocker): a static-key caller had no per-runtime identity and could not be
 * revoked individually. Any non-PAT bearer is rejected, whatever env is set.
 */

export const INGEST_SCOPE = "agent_logs:write";

export type IngestPrincipal = { kind: "pat"; tokenId: string; name: string | null };

export type PatResolver = (
  token: string,
) => Promise<{ id: string; scopes: string[]; name: string | null } | null>;

export function parseBearer(header: string | null | undefined): string | null {
  const m = /^bearer\s+(.+)$/i.exec((header ?? "").trim());
  return m ? m[1].trim() : null;
}

/** Issued shape: `cbpat_` + 32 random bytes hex (see create_api_token migrations). */
const PAT_SHAPE_RE = /^cbpat_[0-9a-f]{64}$/;

/** Cheap pre-check so a malformed `cbpat_…` never costs a service-role RPC (M5). */
export function isWellFormedPat(token: string): boolean {
  return PAT_SHAPE_RE.test(token);
}

export async function authorizeIngest(
  header: string | null | undefined,
  deps: { resolvePat: PatResolver },
): Promise<IngestPrincipal | null> {
  const token = parseBearer(header);
  if (!token) return null;
  if (!isWellFormedPat(token)) return null;
  try {
    const r = await deps.resolvePat(token);
    if (r && r.scopes.includes(INGEST_SCOPE)) {
      return { kind: "pat", tokenId: r.id, name: r.name };
    }
  } catch {
    /* fall through -> unauthorized */
  }
  return null;
}
