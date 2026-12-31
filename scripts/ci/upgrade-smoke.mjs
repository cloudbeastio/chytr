#!/usr/bin/env node
// Upgrade smoke for this repository's database migrations, on the supabase/postgres image.
// It installs an EARLIER release, then applies only the migration files that release did not have,
// in filename order, each in ONE strict transaction as the `postgres` role. That is what
// `supabase db push` does on an existing install: a filename the database has recorded is skipped.
// Then it checks the upgraded database is as locked down as a fresh one and, when a second server
// is given, that it has the same schema as a fresh install of this release.
// Needs no secrets and no hosted service. Exit 1 on any failed check.
//
// Env: PGHOST, PGPORT (5432), PGPASSWORD (postgres): the server that is upgraded.
//      PGFRESHPORT (optional): a second, empty server on the same host; this release is installed
//      fresh there and the two schemas are compared.
//      PGADMINUSER (supabase_admin) runs the checks; PGAPPUSER (postgres) applies the migrations.
// Usage: node scripts/ci/upgrade-smoke.mjs --from <checkout of the earlier release> [--dir .]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { clientGrantSql } from "./client-grants.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const dir = path.resolve(opt("--dir", "."));
const from = opt("--from", null);
if (!from) { console.error("usage: upgrade-smoke.mjs --from <checkout of the earlier release> [--dir .]"); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "scripts/ci/smoke-config.json"), "utf8"));
const newDir = path.join(dir, "supabase/migrations");
const oldDir = path.join(path.resolve(from), "supabase/migrations");
const host = process.env.PGHOST || "localhost";
const password = process.env.PGPASSWORD || "postgres";
const ADMIN = process.env.PGADMINUSER || "supabase_admin";
const APP = process.env.PGAPPUSER || "postgres";
const DB = process.env.PGDATABASE || "postgres";
const upPort = String(process.env.PGPORT || 5432);
const freshPort = process.env.PGFRESHPORT ? String(process.env.PGFRESHPORT) : null;

function psql(port, user, a) {
  return spawnSync("psql", ["-h", host, "-p", port, "-U", user, "-d", DB, "-X", "-q", ...a], {
    encoding: "utf8", maxBuffer: 1 << 28,
    env: { ...process.env, PGPASSWORD: password, PGTZ: "UTC", PGOPTIONS: "-c timezone=UTC -c client_encoding=UTF8" },
  });
}
const q = (port, sql) => { const r = psql(port, ADMIN, ["-tA", "-v", "ON_ERROR_STOP=1", "-c", sql]); return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() }; };
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : " :: " + String(detail).slice(0, 600)}`); };
const list = (d) => fs.readdirSync(d).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
function apply(port, d, f, label) {
  const r = psql(port, APP, ["-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", path.join(d, f)]);
  check(`${label}: ${f} applies as ${APP} in one strict transaction`, r.status === 0, (r.stderr || "").split("\n").filter((l) => /ERROR/.test(l)).slice(0, 3).join(" | ") || r.stderr);
  if (r.status !== 0) throw new Error(`${label}: ${f} did not apply`);
}
const schemaList = cfg.functionSchemas.map((s) => `'${s}'`).join(",");
const notExt = "not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')";
// One line per schema object. Function lines carry the signature, result type, security mode and
// grants; SHAPE leaves the body out, BODY is the body alone.
const SHAPE = `
select 'function|'||p.oid::regprocedure||'|'||pg_get_function_result(p.oid)||'|'||p.prosecdef||'|'||coalesce(p.proacl::text,'') from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and p.prokind in ('f','p')
union all select 'column|'||table_schema||'.'||table_name||'.'||column_name||'|'||data_type||'|'||coalesce(column_default,'')||'|'||is_nullable from information_schema.columns where table_schema in (${schemaList})
union all select 'policy|'||schemaname||'.'||tablename||'|'||policyname||'|'||cmd||'|'||coalesce(qual,'')||'|'||coalesce(with_check,'')||'|'||roles::text from pg_policies
union all select 'trigger|'||c.relnamespace::regnamespace||'.'||c.relname||'|'||pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal
union all select 'index|'||schemaname||'.'||indexname||'|'||indexdef from pg_indexes where schemaname in (${schemaList})
union all select 'constraint|'||conrelid::regclass||'|'||conname||'|'||pg_get_constraintdef(oid) from pg_constraint where connamespace::regnamespace::text in (${schemaList}) and conrelid <> 0
union all select 'relation|'||c.relnamespace::regnamespace||'.'||c.relname||'|'||c.relkind::text||'|'||c.relrowsecurity||'|'||coalesce(c.relacl::text,'') from pg_class c where c.relnamespace::regnamespace::text in (${schemaList}) and c.relkind in ('r','p','v','m','S')
union all select 'view|'||schemaname||'.'||viewname||'|'||md5(definition) from pg_views where schemaname in (${schemaList})
order by 1`;
const BODY = `select p.oid::regprocedure||'|'||md5(p.prosrc) from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and p.prokind in ('f','p') order by 1`;
const lines = (port, sql) => { const r = q(port, sql); if (!r.ok) throw new Error(r.err); return r.out.split("\n").filter(Boolean); };

try {
  const oldFiles = list(oldDir), newFiles = list(newDir);
  check("the earlier release has a baseline", oldFiles[0] === path.basename(cfg.baselineFile), oldFiles.join(","));
  const gone = oldFiles.filter((f) => !newFiles.includes(f));
  check("this release keeps every migration file the earlier release shipped", gone.length === 0, gone.join(","));
  const pending = newFiles.filter((f) => !oldFiles.includes(f));
  const late = pending.filter((f) => f < oldFiles[oldFiles.length - 1]);
  check("every new migration file sorts after the files already applied", late.length === 0, late.join(","));
  console.log(`upgrade-smoke: earlier release has ${oldFiles.length} file(s); ${pending.length} new file(s) to apply: ${pending.join(", ") || "(none)"}`);

  for (const f of oldFiles) apply(upPort, oldDir, f, "earlier release");
  for (const f of pending) apply(upPort, newDir, f, "upgrade");

  const anon = q(upPort, `select coalesce(string_agg(distinct p.proname, ',' order by p.proname), '') from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and has_function_privilege('anon', p.oid, 'EXECUTE')`).out;
  check(`after the upgrade anon can EXECUTE only the allowlist (${cfg.anonExecuteAllowlist.length} functions)`, anon === [...cfg.anonExecuteAllowlist].sort().join(","), anon);
  const pub = q(upPort, `select count(*) from pg_proc p where p.pronamespace::regnamespace::text in (${schemaList}) and ${notExt} and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE')`).out;
  check("after the upgrade PUBLIC can EXECUTE no function in the product schemas", pub === "0", `count=${pub}`);
  const noRls = q(upPort, `select coalesce(string_agg(n.nspname||'.'||c.relname, ','), '') from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and n.nspname in (${schemaList}) and not c.relrowsecurity`).out.split(",").filter(Boolean).filter((t) => !cfg.rlsExceptions.includes(t));
  check("after the upgrade row level security is on for every table in the product schemas", noRls.length === 0, noRls.join(","));
  const grants = q(upPort, clientGrantSql(cfg.clientTableGrants));
  check("after the upgrade anon and authenticated hold only the table grants they need (integration_secrets: none)", grants.ok && grants.out === "", grants.err || grants.out);
  // The escalate_* helpers run as their owner and are called by scheduled jobs only: a signed-in user must not reach them.
  const esc = (port) => q(port, `select coalesce(string_agg(p.proname, ',' order by p.proname), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'escalate\\_%' escape '\\' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'EXECUTE')`).out;
  check("after the upgrade a signed-in user can EXECUTE no escalate_* SECURITY DEFINER function", esc(upPort) === "", esc(upPort));

  // The key-slot list is rows, not schema: an install whose list is empty cannot save an integration key.
  const slots = (port) => q(port, "select coalesce(string_agg(concat_ws('|', integration_key, slot, label, group_key, env_name, env_aliases::text, is_secret, multiline, required, generatable, sort_order), E'\\n' order by integration_key, slot), '') from public.integration_slots").out;
  check("after the upgrade the key-slot list has rows", slots(upPort) !== "");

  // Follow-up tasks from meetings start at the install date. The first releases shipped a fixed one.
  const cutoff = q(upPort, "select value from public.app_settings where key='meeting_extract.cutoff'").out;
  check("after the upgrade the meeting cutoff is no longer the shipped date", cutoff !== "" && cutoff !== "2026-01-01T00:00:00Z", cutoff);

  // Setting up background jobs after an upgrade gives the same jobs as on a new install.
  if (q(upPort, "select to_regnamespace('cron') is not null").out === "t") {
    const s = q(upPort, "set role service_role; select public.background_jobs_setup('http://api.supabase.internal:8000')");
    const jobs = q(upPort, "select coalesce(string_agg(jobname || ':' || active, ',' order by jobname), '') from cron.job").out;
    const want = [...cfg.backgroundJobs.on.map((j) => `${j}:true`), ...cfg.backgroundJobs.off.map((j) => `${j}:false`)];
    const byName = (a) => a.split(",").sort().join(",");
    check("after the upgrade the background jobs are exactly the expected list", s.ok && byName(jobs) === byName(want.join(",")), s.err || jobs);
  }
  if (freshPort) {
    for (const f of newFiles) apply(freshPort, newDir, f, "fresh install");
    check("on a fresh install a signed-in user can EXECUTE no escalate_* SECURITY DEFINER function", esc(freshPort) === "", esc(freshPort));
    check("the upgraded key-slot list equals a fresh install's", slots(upPort) === slots(freshPort));
    const up = new Set(lines(upPort, SHAPE)), fresh = new Set(lines(freshPort, SHAPE));
    const onlyUp = [...up].filter((l) => !fresh.has(l)), onlyFresh = [...fresh].filter((l) => !up.has(l));
    const show = (a) => a.slice(0, 8).map((l) => l.slice(0, 160)).join("\n  ");
    check("the upgraded schema has nothing a fresh install lacks (tables, columns, functions, grants, policies, triggers, indexes)", onlyUp.length === 0, `${onlyUp.length} object(s):\n  ${show(onlyUp)}`);
    check("a fresh install has nothing the upgraded schema lacks", onlyFresh.length === 0, `${onlyFresh.length} object(s):\n  ${show(onlyFresh)}`);
    // Function bodies are reported, not failed: a release may rename a local variable inside a function
    // the earlier baseline already created, which changes the text and not the behaviour.
    const freshBody = new Set(lines(freshPort, BODY));
    const differ = lines(upPort, BODY).filter((l) => !freshBody.has(l)).map((l) => l.split("|")[0]);
    console.log(`upgrade-smoke: ${differ.length} function(s) keep the earlier release's body text${differ.length ? ": " + differ.slice(0, 40).join(", ") : ""}`);
  } else {
    console.log("upgrade-smoke: PGFRESHPORT not set; schema comparison with a fresh install skipped");
  }
} catch (e) {
  check("upgrade smoke harness", false, e.message);
}
const failed = results.filter((ok) => !ok).length;
console.log(`upgrade-smoke: ${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
