# Cockpit first-class API routes

Session-cookie auth (Supabase SSR). Handlers call `lib/cbmain.ts` RPCs — UI never
talks to PostgREST/RPC directly.

Base path: **`/cockpit/api/*`** (`app/cockpit/api/`).

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/cockpit/api/cockpit` | Full `cockpit_data` aggregate |
| GET | `/cockpit/api/dash` | Dash tiles (`cockpit_dash`; `?domain=LD\|CB\|shared`) |
| GET/POST | `/cockpit/api/tasks` | List / create |
| POST | `/cockpit/api/tasks/:id/promote` | A person promotes the task (approval+resolve) |
| POST | `/cockpit/api/tasks/:id/complete` | Complete ungated doing task |
| POST | `/cockpit/api/tasks/:id/close` | Close-gated ack |
| POST | `/cockpit/api/tasks/:id/stuck` | Mark stuck |
| GET | `/cockpit/api/approvals` | Pending approvals |
| PATCH | `/cockpit/api/approvals/:id` | Approve / reject |
| GET/POST | `/cockpit/api/comments` | List / create (+ related links) |
| PATCH | `/cockpit/api/comments/:id` | Ack / applied / dismiss |
| GET | `/cockpit/api/campaigns` | Campaigns |
| GET, POST, PATCH | `/cockpit/api/campaigns/:id/sending-list` | Members and the Resend segment (T#######) |
| POST | `/cockpit/api/campaigns/:id/sending-list/check` | Compare with the segment, read-only in Resend |
| GET | `/cockpit/api/sales` | Deals |
| GET | `/cockpit/api/projects` | Projects |
| GET | `/cockpit/api/accounts` | CRM accounts |
| GET | `/cockpit/api/contacts` | CRM contacts |
| GET | `/cockpit/api/territories` | Territory coverage slices |
| GET | `/cockpit/api/pipeline` | Campaign members + CRM prospects + SDR intake |
| GET | `/cockpit/api/runtimes` | Agent runtimes (`?all=1` includes disabled) |
| POST | `/cockpit/api/runtimes` | Upsert runtime (token → Vault) |
| POST | `/cockpit/api/runtimes/:id/disable` | Disable runtime |
| POST | `/cockpit/api/runtimes/:id/instant-task` | A person's instant task — INSERT `todo` on the runtime desk |
| GET | `/cockpit/api/integrations` | Provider connections |
| GET/POST | `/cockpit/api/integrations/chytr` | Chytr drain status / save (Vault) |
| POST | `/cockpit/api/integrations/chytr/test` | Ping chytr with stored chk_ |
| POST | `/cockpit/api/integrations/chytr/backfill` | Trigger chytr backfill pages |
| POST | `/cockpit/api/integrations/connect` | OAuth start → `{ authorize_url }` |
| POST | `/cockpit/api/integrations/revoke` | Disconnect |
| GET | `/cockpit/api/tokens` | PAT list + scopes + permission sets |
| POST | `/cockpit/api/tokens` | Issue PAT (extras + setIds; plaintext once) |
| POST | `/cockpit/api/tokens/:id/revoke` | Revoke PAT |
| POST | `/cockpit/api/tokens/:id/scopes` | Update freeform extras (+ recompute) |
| POST | `/cockpit/api/tokens/:id/sets` | Replace permission set membership |
| GET/POST/PATCH | `/cockpit/api/permission-sets` | List/upsert/archive permission sets |
| GET/POST | `/cockpit/api/workflows` | List / create workflow templates (`workflow_template_upsert`) |
| GET/PATCH | `/cockpit/api/workflows/:id` | Read / edit template + steps + activity filter |
| GET | `/cockpit/api/timeline` | Upcoming briefs + past meetings |
| POST | `/cockpit/api/timeline/link` | Stamp `meeting_note.metadata.event_id` (Gap ↔ notes; leftovers after the SQL stamp) |
| GET | `/cockpit/api/notifications` | Unread notifications |
| PATCH | `/cockpit/api/notifications/:id` | Mark `read` \| `dismissed` |
| GET | `/cockpit/api/health` | KG health / extraction hygiene |
| GET | `/cockpit/api/queue` | Enriched ops queue (binds + ticks) |
| POST | `/cockpit/api/queue/bind` | Set/clear job `primary_runtime_id` |
| POST | `/cockpit/api/queue/heartbeat` | `bootstrap` \| `run_now` |
| GET | `/cockpit/api/entities/:table/:id` | Entity drawer (`contacts`/`accounts`/`deals`/`projects`/`campaigns`/`territories`/`campaign_members`/`sdr_prospects`) |
| GET | `/cockpit/api/classifiers/stats` | Per-flow usage stats (any signed-in session) |
| GET/POST | `/cockpit/api/classifiers/flows` | List / create classifier flows (`classifiers:read` / `classifiers:write`, or admin app session) |
| GET/PATCH | `/cockpit/api/classifiers/flows/:flowKey` | Read / edit flow metadata |
| POST | `/cockpit/api/classifiers/flows/:flowKey/question-sets` | Append an immutable question-set version (`pin` optional) |
| POST | `/cockpit/api/classifiers/flows/:flowKey/question-sets/:id/pin` | Pin a question set on its flow |

All return `{ ok: true, ... }` or `{ ok: false, error }` with 4xx/5xx.

Verdict apply status lives on Approvals + `cockpit_feedback` (no Ops Feedback tab).

## MCP (separate surface)

| Method | Path | Purpose |
|--------|------|---------|
| GET/POST | `/api/mcp` | MCP JSON-RPC — proxies cb-main Edge `mcp` (Bearer PAT/JWT) |
| GET | `/.well-known/oauth-protected-resource` | RFC 9728 resource metadata |

Files: `app/api/mcp/route.ts`, `app/.well-known/oauth-protected-resource/route.ts`.
