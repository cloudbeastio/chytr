#!/usr/bin/env node
// Fresh-install smoke for this repository's database migrations, on the supabase/postgres image.
// Applies every file in supabase/migrations in filename order, each in ONE strict transaction as the
// `postgres` role (what `supabase db push` does), then checks the install is empty, locked down and
// claimable only by the first admin the setup command creates. Needs no secrets and no hosted service: CI starts the image as a
// service container. Exit 1 on any failed check.
//
// Env: PGHOST, PGPORT (5432), PGPASSWORD (postgres). PGADMINUSER (supabase_admin) runs the checks;
// PGAPPUSER (postgres) applies the migrations.
// Usage: node scripts/ci/install-smoke.mjs [--dir .]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { clientGrantSql } from "./client-grants.mjs";

const args = process.argv.slice(2);
const dir = path.resolve(args.includes("--dir") ? args[args.indexOf("--dir") + 1] : ".");
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "scripts/ci/smoke-config.json"), "utf8"));
const migDir = path.join(dir, "supabase/migrations");
const base = { host: process.env.PGHOST || "localhost", port: String(process.env.PGPORT || 5432), password: process.env.PGPASSWORD || "postgres" };
const ADMIN = process.env.PGADMINUSER || "supabase_admin";
const APP = process.env.PGAPPUSER || "postgres";
const DB = process.env.PGDATABASE || "postgres";

function psql(user, a) {
  return spawnSync("psql", ["-h", base.host, "-p", base.port, "-U", user, "-d", DB, "-X", "-q", ...a], {
    encoding: "utf8", maxBuffer: 1 << 28,
    env: { ...process.env, PGPASSWORD: base.password, PGTZ: "UTC", PGOPTIONS: "-c timezone=UTC -c client_encoding=UTF8" },
  });
}
const q = (sql) => { const r = psql(ADMIN, ["-tA", "-v", "ON_ERROR_STOP=1", "-c", sql]); return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() }; };
const qAs = (role, sql) => q(`set role ${role}; ${sql}`);
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " :: " + String(detail).slice(0, 400)}`); };
const schemaList = cfg.functionSchemas.map((s) => `'${s}'`).join(",");
const notExt = "not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')";

try {
  const files = fs.readdirSync(migDir).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
  check("supabase/migrations has a baseline", files[0] === path.basename(cfg.baselineFile), files.join(","));
  for (const f of files) {
    const r = psql(APP, ["-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", path.join(migDir, f)]);
    check(`${f} applies as ${APP} in one strict transaction`, r.status === 0, (r.stderr || "").split("\n").filter((l) => /ERROR/.test(l)).slice(0, 3).join(" | ") || r.stderr);
    if (r.status !== 0) throw new Error(`migration ${f} did not apply`);
  }

  if (q("select to_regnamespace('cron') is not null").out === "t") check("the migrations schedule no cron job (setup creates them)", q("select count(*) from cron.job").out === "0", q("select string_agg(jobname, ',') from cron.job").out);
  const empty = cfg.emptyTables.map((t) => [t, q(`select count(*) from ${t}`).out]);
  check("no seed rows in data tables", empty.every(([, n]) => n === "0"), JSON.stringify(empty));
  // The first admin holds the install owner id (scripts/setup.mjs creates the user with it). The
  // baseline assigns that id as owner in column defaults and functions, so it must become a real person.
  const OWNER = cfg.installOwner;
  check("owner setting is the install owner id before setup", q("select value from public.app_settings where key='owner_user_id'").out === OWNER);
  check("no user holds the install owner id before setup", q(`select count(*) from auth.users where id='${OWNER}'`).out === "0");

  const anon = q(`select coalesce(string_agg(distinct p.proname, ',' order by p.proname), '') from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and has_function_privilege('anon', p.oid, 'EXECUTE')`).out;
  check(`anon can EXECUTE only the allowlist (${cfg.anonExecuteAllowlist.length} functions)`, anon === [...cfg.anonExecuteAllowlist].sort().join(","), anon);
  const pub = q(`select count(*) from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')`).out;
  check("PUBLIC can EXECUTE no function in the product schemas", pub === "0", `count=${pub}`);
  const noRls = q(`select coalesce(string_agg(n.nspname||'.'||c.relname, ','), '') from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and n.nspname in (${schemaList}) and not c.relrowsecurity`).out.split(",").filter(Boolean).filter((t) => !cfg.rlsExceptions.includes(t));
  check("row level security is on for every table in the product schemas", noRls.length === 0, noRls.join(","));

  const grants = q(clientGrantSql(cfg.clientTableGrants));
  check("anon and authenticated hold only the table grants they need (integration_secrets: none)", grants.ok && grants.out === "", grants.err || grants.out);

  // A user made by hand has a random id and cannot claim the install.
  const hand = "00000000-0000-4000-8000-0000000000c1"; // placeholder shape: the scrub check holds the tree to it
  check("create a hand-made auth user", q(`insert into auth.users(id, email, aud, role) values ('${hand}', 'ci-hand@example.com', 'authenticated', 'authenticated')`).ok);
  const h1 = qAs("service_role", "select public.bootstrap_owner('ci-hand@example.com')");
  check("bootstrap_owner refuses a hand-made user and names the setup command", !h1.ok && /scripts\/setup\.mjs/.test(h1.err), h1.err || h1.out);
  // What scripts/setup.mjs does through the Auth admin API.
  check("create the first admin with the install owner id", q(`insert into auth.users(id, email, aud, role) values ('${OWNER}', 'ci-owner@example.com', 'authenticated', 'authenticated')`).ok);
  for (const role of ["anon", "authenticated"]) {
    const d = qAs(role, "select public.bootstrap_owner('ci-owner@example.com')");
    check(`bootstrap_owner is refused to ${role}`, !d.ok && /permission denied/.test(d.err), d.err || d.out);
  }
  const b1 = qAs("service_role", "select public.bootstrap_owner('ci-owner@example.com')");
  check("bootstrap_owner claims the install as service_role", b1.ok, b1.err);
  check("owner_user_id is the first admin", q("select value from public.app_settings where key='owner_user_id'").out === OWNER);
  check("exactly one owner membership, the first admin's", q("select count(*) || ':' || min(user_id::text) from public.workspace_members where role='owner'").out === `1:${OWNER}`);
  const b2 = qAs("service_role", "select public.bootstrap_owner('ci-owner@example.com')");
  check("a second bootstrap_owner is refused", !b2.ok && /owner already set/.test(b2.err), b2.err);
  const b3 = qAs("service_role", "select public.bootstrap_owner('ci-hand@example.com')");
  check("another user cannot claim afterwards", !b3.ok && /owner already set/.test(b3.err), b3.err);
  {
    // A new install must be able to save an integration key. The slot list ships as rows; the value
    // goes to Vault and no signed-in user, admin included, can read it back.
    const asOwner = (sql) => q(`set role authenticated; select set_config('request.jwt.claim.sub','${OWNER}',false), set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claims','{"sub":"${OWNER}","role":"authenticated"}',false); ${sql}`);

    const slotCount = q("select count(*) from public.integration_slots");
    check("the key-slot list ships with the install (public.integration_slots)", slotCount.ok && parseInt(slotCount.out.trim(), 10) > 0, slotCount.out);

    const KEY = "smoke-exa-key-9f3a";
    const setRes = asOwner(`select public.integration_credential_set('exa','api_key','${KEY}')`);
    check("the first admin can save an integration key", setRes.ok, setRes.err);

    const vaultRes = q(`select d.decrypted_secret from public.integration_secrets s join vault.decrypted_secrets d on d.id = s.vault_secret_id where s.integration_key='exa' and s.slot='api_key'`);
    check("the saved key is in Vault", vaultRes.ok && vaultRes.out.trim() === KEY, vaultRes.out);

    const r1 = asOwner("select count(*) from public.integration_secrets"); // refused, or RLS shows no row
    const hidden = !r1.ok || r1.out.split("\n").pop() === "0";
    const r2 = asOwner("select * from public.integration_slots_status()");
    const r3 = asOwner("select public.integration_secret_get('exa','api_key')");
    check("the saved key is write-only for a signed-in admin", hidden && r2.ok && !r2.out.includes(KEY) && !r3.ok, `hidden=${hidden} r2.ok=${r2.ok} r3.ok=${r3.ok}`);

    const badSlot = asOwner(`select public.integration_credential_set('no-such','slot','x')`);
    check("a slot that is not in the list is refused as unknown_slot", !badSlot.ok && /unknown_slot/.test(badSlot.err || ""), badSlot.err);

    q("delete from public.integration_audit where integration_key='exa'");
    q("delete from vault.secrets where id in (select vault_secret_id from public.integration_secrets where integration_key='exa')");
    q("delete from public.integration_secrets where integration_key='exa'");
  }
  if (q("select to_regnamespace('cron') is not null").out === "t") {
    // The database starts the workers. Setup creates exactly the jobs in the list; a job that costs money
    // or sends anything starts off.
    const JOBS = cfg.backgroundJobs;
    let r = q("select count(*) from cron.job");
    check("no background job exists before setup", r.out === "0", r.err);
    r = qAs("anon", "select public.background_jobs_setup('http://api.supabase.internal:8000')");
    check("background_jobs_setup is refused to anon", !r.ok && /permission denied/.test(r.err), r.err);
    r = qAs("authenticated", "select public.background_jobs_setup('http://api.supabase.internal:8000')");
    check("background_jobs_setup is refused to authenticated", !r.ok && /permission denied/.test(r.err), r.err);
    r = qAs("service_role", "select public.background_jobs_setup('https://x.example.com/rest')");
    check("background_jobs_setup refuses an address with a path", !r.ok && /project URL must look like/.test(r.err), r.err);
    r = qAs("service_role", "select public.background_jobs_setup('http://api.supabase.internal:8000')");
    check("background_jobs_setup creates the jobs", r.ok, r.err);
    r = q("select string_agg(jobname, ',' order by jobname collate \"C\") from cron.job where active");
    check("the jobs that are on are exactly the expected list", r.out === [...JOBS.on].sort().join(","), r.out);
    r = q("select string_agg(jobname, ',' order by jobname collate \"C\") from cron.job where not active");
    check("the jobs that are off are exactly the expected list", r.out === [...JOBS.off].sort().join(","), r.out);
    r = q("select count(*) from cron.job c join public.background_job_catalog cat using(jobname) where c.active and (cat.spends_model or cat.sends_outbound)");
    check("no job that spends money or sends anything is on", r.out === "0", r.out);
    r = q("select count(*) from public.routine_config where enabled");
    check("no worker that calls a model is switched on", r.out === "0", r.out);
    r = q("select length(decrypted_secret) from vault.decrypted_secrets where name='edge_cron_secret'");
    check("the job secret is random and stored in Vault", r.out === "64", r.out);
    r = q("select jobname from public.background_job_catalog order by sort");
    const failures = [];
    for (const name of r.out.split("\n")) {
      const cmd = q(`select command from public.background_job_catalog where jobname='${name}'`).out;
      const rr = q(cmd);
      if (!rr.ok) failures.push(`${name}: ${rr.err}`);
    }
    check("every job command runs", failures.length === 0, failures.join("; "));
    q("select cron.alter_job(job_id := (select jobid from cron.job where jobname='notion-sync-poll'), active := true)");
    q("select cron.alter_job(job_id := (select jobid from cron.job where jobname='goose-prune'), active := false)");
    const secretBefore = q("select decrypted_secret from vault.decrypted_secrets where name='edge_cron_secret'").out;
    r = qAs("service_role", "select public.background_jobs_setup('http://api.supabase.internal:8000')");
    const parsed = r.ok ? JSON.parse(r.out.split("\n").pop()) : { created: [r.err] };
    const secretAfter = q("select decrypted_secret from vault.decrypted_secrets where name='edge_cron_secret'").out;
    const notionActive = q("select active from cron.job where jobname='notion-sync-poll'").out;
    const gooseActive = q("select active from cron.job where jobname='goose-prune'").out;
    check("running setup again changes nothing", parsed.created.length === 0 && parsed.secret_created === false && secretBefore === secretAfter && notionActive === "t" && gooseActive === "f", JSON.stringify(parsed));

    // An agent asks, a person decides. The agent's own approval is refused and the job stays off.
    const asAdmin = (sql) => q(`set role authenticated; select set_config('request.jwt.claim.sub','${OWNER}',false), set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claims','{"sub":"${OWNER}","role":"authenticated"}',false); ${sql}`);
    const isOn = (name) => q(`select active from cron.job where jobname='${name}'`).out === "t";
    const card = "(select id from public.approvals where item_type='background_job_enable')";
    r = qAs("service_role", "select public.background_job_propose('resend-publisher-tick', 'smoke')->>'pending_approval'");
    check("an agent can propose turning a job on, and it stays off", r.ok && r.out.endsWith("true") && !isOn("resend-publisher-tick"), r.err || r.out);
    r = qAs("service_role", `select public.resolve_approval(${card}, 'approved', null, 'smoke', 'agent')`);
    check("an agent cannot approve the card", !r.ok && !isOn("resend-publisher-tick"), r.err || r.out);
    const asOauthApp = (sql) => q(`set role authenticated; select set_config('request.jwt.claim.sub','${OWNER}',false), set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claims','{"sub":"${OWNER}","role":"authenticated","client_id":"oauth-app"}',false); ${sql}`);
    r = asOauthApp(`select public.resolve_approval(${card}, 'approved')`);
    check("an agent connected over OAuth by that admin cannot approve it either", !r.ok && r.err && r.err.includes("only a signed-in admin") && !isOn("resend-publisher-tick"), r.err || r.out);
    r = asAdmin(`select public.resolve_approval(${card}, 'approved')->>'resolved'`);
    check("the first admin approves the card and the job is on", r.ok && isOn("resend-publisher-tick"), r.err || r.out);
    r = asAdmin("select public.ops_cron_set_active('resend-publisher-tick', false)");
    check("the Queues switch turns a job off", r.ok && !isOn("resend-publisher-tick"), r.err || r.out);
    r = asOauthApp("select public.ops_cron_set_active('resend-publisher-tick', true)");
    check("an agent connected over OAuth by that admin cannot use the Queues switch", !r.ok && r.err && r.err.includes("an agent cannot turn a background job") && !isOn("resend-publisher-tick"), r.err || r.out);
    r = asOauthApp(`select public.cockpit_agent_wakes_save('{"wakes_on":true}'::jsonb)`);
    check("nor turn on agent wake-ups", !r.ok && r.err && r.err.includes("an agent cannot change agent wake-ups") && !isOn("ops-heartbeat-tick"), r.err || r.out);
    r = asAdmin("select public.ops_cron_set_active('no-such-job', true)");
    check("the Queues switch refuses a job that is not in the list", !r.ok, r.out);
    q("select cron.unschedule('process-rag-jobs')");
    r = asAdmin("select public.ops_heartbeat_bootstrap()->'created'");
    check("the Queues repair button creates a missing job", r.ok && isOn("process-rag-jobs"), r.err || r.out);
    r = qAs("service_role", "select jsonb_array_length(s->'features')::text || ' ' || (s::text like '%could not run%')::text from public.setup_status() s");
    check("setup_status reports every part of a new install, and every check runs", r.ok && /^\d{2,} false$/.test(r.out.split("\n").pop()), r.err || r.out);
    // The Notion sync saves real notes, so turning it on needs a passed check first, whoever asks.
    const NOTION = "notion-sync-poll";
    const run = (status, error, opts = '{"dryRun":true}') => q(`insert into public.routine_runs (routine_slug, status, error, started_at, finished_at, metadata) values ('notion-sync', '${status}', ${error ? `'${error}'` : "null"}, clock_timestamp(), clock_timestamp(), '{"opts":${opts},"report":{"missing_ready":3}}')`);
    q(`select cron.alter_job(job_id := (select jobid from cron.job where jobname='${NOTION}'), active := false)`);
    r = asAdmin(`select public.ops_cron_set_active('${NOTION}', true)`);
    check("the Notion sync cannot be turned on before a check", !r.ok && /has not been checked yet/.test(r.err) && !isOn(NOTION), r.err || r.out);
    run("error", "No Notion key is saved.");
    r = qAs("service_role", `select public.background_job_propose('${NOTION}', 'smoke')`);
    check("an agent cannot ask for it after a failed check, and is told why", r.ok && /check_required/.test(r.out) && /No Notion key is saved/.test(r.out), r.err || r.out);
    run("success", null, '{"dryRun":true,"dbId":"another"}');
    r = asAdmin(`select public.ops_cron_set_active('${NOTION}', true)`);
    check("a check of some other database does not count", !r.ok && !isOn(NOTION), r.err || r.out);
    run("success");
    r = qAs("service_role", `select public.background_job_propose('${NOTION}', 'smoke')->>'pending_approval'`);
    const summary = q(`select summary from public.approvals where item_type='background_job_enable' and proposed_payload->>'jobname'='${NOTION}'`).out;
    check("after a passed check the card shows how many notes would be saved", r.ok && r.out.endsWith("true") && /found 3 meeting notes to save/.test(summary), r.err || summary);
    r = asAdmin(`select public.integration_credential_set('notion','meetings_database','https://www.notion.so/your-meetings-database')`);
    check("the first admin can save the meetings database", r.ok, r.err);
    r = asAdmin(`select public.ops_cron_set_active('${NOTION}', true)`);
    check("changing the database asks for a new check", !r.ok && /out of date/.test(r.err) && !isOn(NOTION), r.err || r.out);
    run("success");
    r = asAdmin(`select public.ops_cron_set_active('${NOTION}', true)`);
    check("with a passed check it turns on, and so does its worker", r.ok && isOn(NOTION) && q("select enabled from public.routine_config where slug='notion-sync'").out === "t", r.err || r.out);
    asAdmin(`select public.ops_cron_set_active('${NOTION}', false)`);
    q("delete from public.routine_runs where routine_slug='notion-sync'; delete from public.integration_audit where integration_key='notion'; delete from public.integration_secrets where integration_key='notion'");
    r = q("select value::timestamptz between now() - interval '1 day' and now() from public.app_settings where key='meeting_extract.cutoff'");
    check("follow-ups start from the install day, not a fixed past date", r.out === "t", r.err || r.out);
    r = asAdmin("select public.google_sync_status()");
    check("the Integrations screen can read the Google sync state", r.ok && /"job_on": true/.test(r.out) && /"accounts": \[\]/.test(r.out), r.err || r.out);
    check("nobody else can", !qAs("anon", "select public.google_sync_status()").ok);
    check("the sync sees that the first admin exists", qAs("service_role", "select public.notion_meeting_sync_owner_ready()").out.endsWith("t"));
    q(`delete from public.approvals where item_type='background_job_enable'`);
  }
} catch (e) {
  check("smoke harness", false, e.message);
}
const failed = results.filter((ok) => !ok).length;
console.log(`install-smoke: ${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
