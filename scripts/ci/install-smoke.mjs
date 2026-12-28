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

  if (q("select to_regnamespace('cron') is not null").out === "t") check("no scheduled cron jobs ship", q("select count(*) from cron.job").out === "0", q("select string_agg(jobname, ',') from cron.job").out);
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
} catch (e) {
  check("smoke harness", false, e.message);
}
const failed = results.filter((ok) => !ok).length;
console.log(`install-smoke: ${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
