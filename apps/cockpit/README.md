# Chytr Cockpit (Next.js)

Phase C surface for Work + Entities + Settings + **Ops** (Timeline, KG Health,
Queue, Notifications) + entity drawer over **cb-main**. Lives in this repo at
`apps/cockpit/` — no separate app repo. Edge `cockpit-pages` stays dual-run until
product “definition of nailed”. Verdict apply = Approvals + `cockpit_feedback`
(no Ops Feedback tab).

## Local

```bash
cd apps/cockpit
cp .env.example .env.local
# set NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY
npm install
npm run build   # verify
npm run dev
```

Open http://localhost:3000 — sign in with the owner's address (`owner@example.com`) via **email OTP**
(same flow as auth-pages; no password).

## Vercel (Git-linked — required)

Do **not** use truncated `vercel deploy` file uploads. Link the GitHub repo:

1. Project → Settings → Git → connect `your-org/your-repo`
2. **Root Directory** = `apps/cockpit` (critical)
3. **Production Branch** = `main` after merge, or this PR branch until then
   (`cursor/cockpit-next-phase-c-cb43`) — cockpit is not on `main` yet
4. Framework = Next.js (auto)
5. Env (Production + Preview):
   - `NEXT_PUBLIC_SUPABASE_URL` — cb-main brand base (same as other clients)
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` — anon / publishable key
   - `COCKPIT_APP_URL` — this app's public origin (no path). Invites redirect to `<origin>/login`. Do not set it to the Supabase API host. `NEXT_PUBLIC_SITE_URL` / `APP_URL` are aliases.
   - optional: `NEXT_PUBLIC_EDGE_COCKPIT_URL`, `MCP_RESOURCE_URL`, `MCP_AUTH_SERVER`
6. Deploy. Optional domain: `example.com`
7. Supabase Auth → add `<COCKPIT_APP_URL>/login` to the redirect allowlist. Site URL stays the API host used for OAuth consent.
8. Edge `oauth-integrations`: set `OAUTH_UI_RETURN_ORIGINS` to the Cockpit
   origin(s) (comma-separated) so Connect Google/X returns to
   `/settings/integrations` instead of auth-pages. Redeploy that function.

## Route map

| Surface | File path | URL |
|---------|-----------|-----|
| UI pages | `app/(cockpit)/*` | `/tasks`, `/settings/keys`, `/settings/permission-sets`, … |
| Cockpit JSON APIs | `app/cockpit/api/*` | `/cockpit/api/tokens`, `/cockpit/api/permission-sets`, … |
| MCP | `app/api/mcp` | `/api/mcp` (Bearer → cb-main Edge) |

## Seam

- **Browser →** `/cockpit/api/*` (session cookie)
- **Routes →** `lib/cbmain.ts` (cb-main RPCs)
- **Agents →** `/api/mcp` (Bearer PAT/JWT, proxies Edge mcp)
- UI never calls PostgREST/RPC directly. See `app/cockpit/api/README.md`.
