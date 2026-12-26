import {
  createLlmProvider,
  LlmAdminError,
  llmStatusFor,
  listLlmProviders,
  PROVIDER_KEY_RE,
  redactSecret,
} from "@/lib/llms";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";

function fail(e: unknown, secret?: string | null) {
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof LlmAdminError ? llmStatusFor(e) : 500;
  return jsonErr(redactSecret(msg, secret), status);
}

/** GET /cockpit/api/llms/providers — no Vault ids or secrets. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const providers = await listLlmProviders(auth.sb);
    return jsonOk({ ok: true, providers });
  } catch (e) {
    return fail(e);
  }
}

type CreateBody = {
  providerKey?: string;
  endpointUrl?: string;
  enabled?: boolean;
  token?: string;
};

/** POST /cockpit/api/llms/providers — optional token stored in Vault. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  const providerKey = body?.providerKey?.trim() || "";
  const endpointUrl = body?.endpointUrl?.trim() || "";
  const token = body?.token?.trim() || "";
  if (!providerKey) return jsonErr("providerKey required");
  if (!PROVIDER_KEY_RE.test(providerKey)) {
    return jsonErr("providerKey must match ^[a-z][a-z0-9_-]{0,63}$");
  }
  if (!endpointUrl) return jsonErr("endpointUrl required");
  if (!endpointUrl.startsWith("https://")) return jsonErr("endpointUrl must start with https://");
  try {
    const provider = await createLlmProvider(auth.sb, {
      providerKey,
      endpointUrl,
      enabled: body?.enabled ?? false,
      token: token || null,
    });
    return jsonOk({ ok: true, provider }, { status: 201 });
  } catch (e) {
    return fail(e, token);
  }
}
