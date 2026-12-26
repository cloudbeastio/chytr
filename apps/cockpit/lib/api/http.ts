import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";

export function jsonOk<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, { status: 200, ...init });
}

export function jsonErr(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

/** 409 for an approve blocked by unmet predecessors (T#######). */
export function jsonWaiting(message: string, waitingOn: unknown[] = []) {
  return NextResponse.json(
    { ok: false, error: "waiting", message, waiting_on: waitingOn },
    { status: 409 },
  );
}

/** Session-gated handler context. */
export async function requireUser(): Promise<
  | { ok: true; user: User; sb: Awaited<ReturnType<typeof createClient>> }
  | { ok: false; response: NextResponse }
> {
  const sb = await createClient();
  const {
    data: { user },
    error,
  } = await sb.auth.getUser();
  if (error || !user) {
    return { ok: false, response: jsonErr("unauthorized", 401) };
  }
  return { ok: true, user, sb };
}

/**
 * Session-gated AND workspace owner|admin (T#######). 401 when signed out,
 * 403 for a member. Use on every admin-only route; the SQL RPCs behind it
 * stay the second line of defence.
 */
export async function requireAdmin(): Promise<
  | { ok: true; user: User; sb: Awaited<ReturnType<typeof createClient>> }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireUser();
  if (!auth.ok) return auth;
  if (!(await isWorkspaceAdmin(auth.sb, auth.user.id))) {
    return { ok: false, response: jsonErr("Admin access required", 403) };
  }
  return auth;
}

export async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}
