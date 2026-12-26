/**
 * Voice agent HTML (browser WebSocket to xAI; tokens from voice-token).
 */
import { HTML_VOICE } from "./bodies.ts";

function injectClientConfig(html: string): string {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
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
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "GET") return new Response("method_not_allowed", { status: 405 });
  if (!Deno.env.get("SUPABASE_URL")) return new Response("missing SUPABASE_URL", { status: 500 });

  const u = new URL(req.url);
  const page = u.searchParams.get("page") ?? "voice";
  if (page !== "voice") {
    return new Response("unknown page; use ?page=voice", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const out = injectClientConfig(HTML_VOICE);
  const host = (req.headers.get("host") ?? "").toLowerCase();
  const forceHtml = Deno.env.get("AUTH_PAGES_HTML") === "true";
  const contentType = forceHtml || !host.endsWith(".supabase.co")
    ? "text/html; charset=utf-8"
    : "application/xhtml+xml; charset=utf-8";

  return new Response(out, {
    status: 200,
    headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
  });
});
