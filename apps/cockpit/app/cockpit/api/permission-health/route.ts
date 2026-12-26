import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.sb.rpc("permission_health", {});
  if (error) {
    const forbidden =
      error.code === "42501" ||
      /permission denied|not authorized|insufficient.privilege/i.test(
        error.message || "",
      );
    if (forbidden) {
      return jsonOk({ ok: true, permission_health: null, forbidden: true });
    }
    return jsonErr(error.message, 500);
  }
  return jsonOk({
    ok: true,
    permission_health: data ?? null,
    forbidden: false,
  });
}
