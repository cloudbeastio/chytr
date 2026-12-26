import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { runScopedSearch, type ScopedSearchRequest } from "../_shared/scopedSearch.ts";
import {
  bearerFromHeader,
  isOAuthClientToken,
  OAUTH_CLIENT_TOKEN_REJECTED,
} from "../_shared/userAuth.ts";

const MODEL = "gte-small";
const DEFAULT_MATCH_COUNT = 20;
const MAX_MATCH_COUNT = 50;
const MAX_QUERY_LEN = 512;
const EMBED_RETRIES = 1;

const _session = new Supabase.ai.Session(MODEL);

interface SearchRequest {
  query: string;
  match_count?: number;
  offset?: number;
  source_tables?: string[];
  since?: string;
  team_id?: string;
  skip_router?: boolean;
}

async function embedQuery(text: string, attempts = EMBED_RETRIES): Promise<number[]> {
  try {
    const out = await _session.run(text, { mean_pool: true, normalize: true });
    const vec = Array.from(out as Float32Array);
    if (vec.length !== 384) throw new Error(`embed_dim_mismatch: got ${vec.length}`);
    return vec;
  } catch (err) {
    if (attempts > 0) return embedQuery(text, attempts - 1);
    throw err;
  }
}

Deno.serve(async (req: Request) => {
  const requestId = crypto.randomUUID();

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    let body: SearchRequest;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: "invalid JSON body" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const rawQuery = body.query;
    if (!rawQuery || typeof rawQuery !== "string" || rawQuery.trim().length === 0) {
      return new Response(JSON.stringify({ error: "query string required" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const query = rawQuery.trim().slice(0, MAX_QUERY_LEN);
    const matchCount = Math.min(Math.max(body.match_count ?? DEFAULT_MATCH_COUNT, 1), MAX_MATCH_COUNT);
    const offset = Math.max(body.offset ?? 0, 0);
    const sourceTables = Array.isArray(body.source_tables) && body.source_tables.length
      ? body.source_tables
      : null;
    const since = body.since ? new Date(body.since).toISOString() : null;
    const skipRouter = body.skip_router === true;

    const authHeader = req.headers.get("Authorization") ?? "";
    const sbUser = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: authErr } = await sbUser.auth.getUser();
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    // H8: OAuth-client (MCP connector) tokens are valid user JWTs, but their
    // scope floor is enforced only inside `mcp` (rag:read / per-entity reads).
    // This endpoint searches every source table with the service role, so it
    // stays first-party only — OAuth clients use the mcp `search`/`rag_search` tools.
    if (isOAuthClientToken(bearerFromHeader(authHeader))) {
      return new Response(JSON.stringify(OAUTH_CLIENT_TOKEN_REJECTED), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }

    const userId = user.id;
    const teamId: string | null =
      (typeof body.team_id === "string" && body.team_id.length ? body.team_id : null) ??
      (user.app_metadata?.team_id as string | undefined ?? null);

    const serviceSb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } }
    );

    const searchReq: ScopedSearchRequest = {
      query,
      match_count: matchCount,
      offset,
      source_tables: sourceTables,
      since,
      skip_router: skipRouter,
      owner_user_id: userId,
      team_id: teamId,
    };

    const result = await runScopedSearch(sbUser, serviceSb, searchReq, embedQuery);
    return new Response(JSON.stringify(result), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    console.error(`[${requestId}] search_error`, message);
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
