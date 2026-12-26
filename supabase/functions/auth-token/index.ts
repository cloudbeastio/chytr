import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { corsForRequest, jsonResponse, preflight } from "../_shared/cors.ts";

const TIMEOUT_MS = 25_000;

function anonClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_ANON_KEY");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
    }
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const action = String(body.action ?? "signin_password");
    const supabase = anonClient();

    if (action === "signin_password") {
      const email = String(body.email ?? "");
      const password = String(body.password ?? "");
      if (!email || !password) {
        return jsonResponse({ error: "email_and_password_required" }, req, {
          status: 400,
        });
      }
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) {
        return jsonResponse({ error: error.message }, req, { status: 401 });
      }
      return jsonResponse(
        {
          access_token: data.session?.access_token,
          refresh_token: data.session?.refresh_token,
          expires_in: data.session?.expires_in,
          user: data.user,
        },
        req,
      );
    }

    if (action === "verify_email_otp") {
      const email = String(body.email ?? "");
      const token = String(body.token ?? "");
      if (!email || !token) {
        return jsonResponse({ error: "email_and_token_required" }, req, {
          status: 400,
        });
      }
      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: "email",
      });
      if (error) {
        return jsonResponse({ error: error.message }, req, { status: 401 });
      }
      return jsonResponse(
        {
          access_token: data.session?.access_token,
          refresh_token: data.session?.refresh_token,
          expires_in: data.session?.expires_in,
          user: data.user,
        },
        req,
      );
    }

    if (action === "send_email_otp") {
      const email = String(body.email ?? "");
      if (!email) {
        return jsonResponse({ error: "email_required" }, req, { status: 400 });
      }
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false },
      });
      if (error) {
        return jsonResponse({ error: error.message }, req, { status: 400 });
      }
      return jsonResponse({ ok: true }, req);
    }

    return jsonResponse({ error: "unknown_action" }, req, { status: 400 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "server_error";
    console.error("[auth-token]", msg);
    return jsonResponse({ error: "server_error" }, req, { status: 500 });
  } finally {
    clearTimeout(t);
  }
});
