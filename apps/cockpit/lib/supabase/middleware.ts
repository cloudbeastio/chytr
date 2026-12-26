import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/loginCallback";
import { resolveAppHomePathForUser } from "@/lib/resolveAppHomePath";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return supabaseResponse;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        supabaseResponse = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          supabaseResponse.cookies.set(name, value, options);
        }
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isLogin = path === "/login";
  // /api/* = MCP (+ future public APIs); /cockpit/api/* = session JSON APIs
  const isJsonApi =
    path.startsWith("/api/") || path.startsWith("/cockpit/api/");
  const isPublic =
    isLogin ||
    path.startsWith("/auth") ||
    path.startsWith("/.well-known/") ||
    path === "/api/mcp" ||
    path.startsWith("/api/mcp/");

  // JSON APIs return 401 themselves — don't HTML-redirect fetch() callers
  if (!user && !isPublic && !isJsonApi) {
    // Carry the full path + query (not just pathname) so a deep link
    // (`?open=tasks:<id>`) survives the login round trip instead of landing
    // signed-in on a bare list page with the drawer never opening (T#######).
    const target = path + request.nextUrl.search;
    const redirect = request.nextUrl.clone();
    redirect.pathname = "/login";
    redirect.search = "";
    redirect.searchParams.set("next", target);
    return NextResponse.redirect(redirect);
  }

  if (user && isLogin) {
    const nextParam = request.nextUrl.searchParams.get("next");
    const path =
      nextParam != null && nextParam !== ""
        ? safeNextPath(nextParam)
        : await resolveAppHomePathForUser(supabase, user);
    const target = new URL(path, request.nextUrl.origin);
    return NextResponse.redirect(target);
  }

  return supabaseResponse;
}
