/**
 * Serves embedded auth HTML (no Storage). Injects public SUPABASE_URL only.
 *
 * On default `*.supabase.co`, `text/html` Edge responses are rewritten to `text/plain`
 * (https://supabase.com/docs/guides/functions/limits#other-limits--restrictions).
 * Use `application/xhtml+xml`; set `AUTH_PAGES_HTML=true` with a custom domain for `text/html`.
 */
import {
  HTML_ACCOUNT,
  HTML_CONSENT,
  HTML_INTEGRATIONS,
  HTML_SIGNIN,
  HTML_TOKENS,
} from "./bodies.ts";
import { HTML_PRIVACY, HTML_TERMS } from "./legal.ts";

const EMBED: Record<string, string> = {
  signin: HTML_SIGNIN,
  tokens: HTML_TOKENS,
  account: HTML_ACCOUNT,
  integrations: HTML_INTEGRATIONS,
  consent: HTML_CONSENT,
  terms: HTML_TERMS,
  privacy: HTML_PRIVACY,
};

/** Injects public project URL only (never keys into HTML). */
function injectClientConfig(html: string): string {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const anon = (Deno.env.get("SUPABASE_ANON_KEY") ?? "");
  const snip =
    `<script>window.CB_SUPABASE_URL=${JSON.stringify(base)};window.CB_SUPABASE_ANON=${JSON.stringify(anon)};</script>`;
  const re = /<head(\s[^>]*)?>/i;
  const m = html.match(re);
  if (m?.index !== undefined) {
    const end = m.index + m[0].length;
    return html.slice(0, end) + snip + html.slice(end);
  }
  return snip + html;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "GET") {
    return new Response("method_not_allowed", { status: 405 });
  }
  if (!Deno.env.get("SUPABASE_URL")) {
    return new Response("missing SUPABASE_URL", { status: 500 });
  }
  const u = new URL(req.url);
  // OAuth: prefer ?authorization_id= only. Legacy misconfig: ?page=consent?authorization_id= (second ?) — parse manually.
  const rawPage = u.searchParams.get("page");
  const keyFromPage = rawPage
    ? rawPage.includes("?")
      ? rawPage.slice(0, rawPage.indexOf("?"))
      : rawPage
    : null;
  const authZ =
    u.searchParams.get("authorization_id") ??
    u.search.match(/[?&]authorization_id=([^&?]+)/)?.[1] ??
    (rawPage && rawPage.includes("authorization_id=")
      ? rawPage.match(/authorization_id=([^&?]+)/)?.[1]
      : null);
  let page = "signin";
  if (keyFromPage && EMBED[keyFromPage]) {
    page = keyFromPage;
  } else if (authZ) {
    page = "consent";
  }
  const body = EMBED[page];
  if (!body) {
    return new Response("unknown page; use ?page=signin|tokens|account|integrations|consent|terms|privacy", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const out = injectClientConfig(body);
  const host = (req.headers.get("host") ?? "").toLowerCase();
  const forceHtml = Deno.env.get("AUTH_PAGES_HTML") === "true";
  const onDefaultSupabaseHost = host.endsWith(".supabase.co");
  const contentType = forceHtml || !onDefaultSupabaseHost
    ? "text/html; charset=utf-8"
    : "application/xhtml+xml; charset=utf-8";
  return new Response(out, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=60",
    },
  });
});
