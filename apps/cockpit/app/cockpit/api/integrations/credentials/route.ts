import { jsonErr, jsonOk, readJson, requireAdmin } from "@/lib/api/http";
import { clearAnthropicKeyCache, reportAnthropicAuth, testAnthropicKey } from "@/lib/anthropicKey";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";

function isAnthropicKeySlot(key: string, slot: string): boolean {
  return key.toLowerCase() === "anthropic" && slot.toLowerCase() === "api_key";
}

/**
 * T####### test on save: one authenticated GET /v1/models with the NEW key, from
 * the server, before anything is stored. 401/403 refuses the save (the existing
 * key is untouched); a network error, timeout or 5xx refuses too ("couldn't
 * test"), so nothing is overwritten silently. Only a 200 stores the key, through
 * the service_role-only integration_anthropic_key_set_tested RPC (the user-JWT
 * integration_credential_set refuses anthropic.api_key). The key value is never
 * logged or returned.
 */
async function setAnthropicKeyTested(userId: string, value: string) {
  const test = await testAnthropicKey(value.trim());
  if (test.verdict === "invalid") {
    return jsonErr(
      `Anthropic rejected this key (${test.status}). Nothing was saved; the current key is unchanged.`,
      400,
    );
  }
  if (test.verdict === "untestable") {
    return jsonErr(
      `Couldn't test the key against Anthropic (${test.reason}). Nothing was saved; the current key is unchanged. Try again.`,
      502,
    );
  }
  const svc = createServiceRoleClient();
  const { error } = await svc.rpc("integration_anthropic_key_set_tested", {
    p_value: value,
    p_actor: userId,
  });
  if (error) return rpcFail(error.message);
  clearAnthropicKeyCache();
  // The key just authenticated: clear any open "Anthropic key rejected" alert.
  await reportAnthropicAuth(true, "settings-integrations-save", 200, { force: true });
  return jsonOk({ ok: true, tested: true, message: "Anthropic accepted the key. Saved." });
}

type Body = {
  action?: "set" | "clear" | "generate";
  integration_key?: string;
  slot?: string;
  value?: string;
};

const SLOT_LIST_FIX = "Apply the latest database migrations (supabase db push), then try again.";

function rpcFail(message: string) {
  if (/forbidden/i.test(message)) return jsonErr("Admin access required", 403);
  // T#######: integration_slots has no row for this slot (an install whose list was never seeded).
  if (/unknown_slot/i.test(message)) {
    return jsonErr(`Nothing was saved: this key is not in the install's key-slot list. ${SLOT_LIST_FIX}`, 409);
  }
  // Raised both for a slot that is not generatable and for one missing from the list.
  if (/not_generatable/i.test(message)) {
    return jsonErr(`This key can't be generated here. If the install's key-slot list is empty: ${SLOT_LIST_FIX}`, 409);
  }
  if (/invalid_pem/i.test(message)) {
    return jsonErr("Paste the full PEM private key, including the BEGIN and END lines.", 400);
  }
  return jsonErr(message, 500);
}

/** GET /cockpit/api/integrations/credentials — slot catalog + set/unset status (no secrets). */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  try {
    const { data, error } = await auth.sb.rpc("integration_slots_status");
    if (error) return rpcFail(error.message);
    return jsonOk({ ok: true, slots: data ?? [] });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/** POST — set | clear | generate one slot. Only `generate` returns a value (once). */
export async function POST(request: Request) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  if (!body) return jsonErr("invalid json", 400);
  const key = (body.integration_key ?? "").trim();
  const slot = (body.slot ?? "").trim();
  if (!key || !slot) return jsonErr("integration_key and slot required", 400);

  try {
    if (body.action === "set") {
      const value = body.value ?? "";
      if (!value.trim()) return jsonErr("value required", 400);
      if (isAnthropicKeySlot(key, slot)) return await setAnthropicKeyTested(auth.user.id, value);
      const { error } = await auth.sb.rpc("integration_credential_set", {
        p_integration_key: key,
        p_slot: slot,
        p_value: value,
        p_user_id: null,
      });
      if (error) return rpcFail(error.message);
      return jsonOk({ ok: true });
    }
    if (body.action === "clear") {
      const { error } = await auth.sb.rpc("integration_credential_clear", {
        p_integration_key: key,
        p_slot: slot,
        p_user_id: null,
      });
      if (error) return rpcFail(error.message);
      if (isAnthropicKeySlot(key, slot)) clearAnthropicKeyCache();
      return jsonOk({ ok: true });
    }
    if (body.action === "generate") {
      const { data, error } = await auth.sb.rpc("integration_credential_generate", {
        p_integration_key: key,
        p_slot: slot,
      });
      if (error) return rpcFail(error.message);
      return jsonOk({ ok: true, value: data });
    }
    return jsonErr("action must be set | clear | generate", 400);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
