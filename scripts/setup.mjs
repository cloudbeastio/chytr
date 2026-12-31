#!/usr/bin/env node
// First-run setup. Run it once, after the database is up (supabase start, or
// supabase db push on a hosted project).
//
// It asks for an email address, creates that person as the first admin, makes
// them the owner of the install, and runs supabase/seed.sql again so the default
// project exists. Records that agents create are owned by this person.
//
// Then it sets up the background jobs: it stores the address the database calls Edge
// Functions on, has the database make its own job secret, and creates the jobs. Jobs that
// call a paid model or send email are created switched off.
//
// The first admin is created with a fixed user id (OWNER_ID below). The database
// assigns that id as the owner of records made by agents and background jobs, so
// it has to belong to a real person. A user added by hand in the Supabase
// dashboard gets a random id and cannot be the first admin; bootstrap_owner
// refuses it.
//
// Usage:   node scripts/setup.mjs [--email <address>]
//          SETUP_EMAIL=<address> node scripts/setup.mjs     (unattended)
//          node scripts/setup.mjs --jobs-only    set up the background jobs and stop.
//          Use it after upgrading a hosted project. Needs no email and no DATABASE_URL.
// Env:     SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL. On a local
//          stack they are read from "supabase status" when not set.
//          JOBS_PROJECT_URL: the address the database reaches your project on, when it is
//          not SUPABASE_URL. A local stack uses the address inside its own Docker network.
// Needs:   Node 22+, psql.
// Safe to run again with the same address. A different address is refused.
// Exit:    0 done, 1 failed, 2 bad usage or missing settings.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const OWNER_ID = "00000000-0000-0000-0000-000000000001";

// Inside a local stack 127.0.0.1 is the database container itself. The Supabase CLI gives the API
// gateway this name on the stack's own network.
const LOCAL_JOBS_URL = "http://api.supabase.internal:8000";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = join(scriptDir, "..");
const seedPath = join(root, "supabase", "seed.sql");

function fail(msg) {
  process.stderr.write(`setup: ${msg}\n`);
  process.exit(1);
}

function parseArgs() {
  const argv = process.argv.slice(2);
  let email = null;
  let help = false;
  let jobsOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--jobs-only") {
      jobsOnly = true;
    } else if (arg === "--email") {
      i++;
      if (i < argv.length) {
        email = argv[i];
      } else {
        process.stderr.write("setup: --email needs an address\n");
        process.exit(2);
      }
    } else if (arg.startsWith("--email=")) {
      email = arg.slice("--email=".length);
    } else if (!arg.startsWith("-") && email === null) {
      email = arg;
    }
  }

  if (help) {
    process.stdout.write(
      "Usage: node scripts/setup.mjs [--email <email>] [<email>]\n" +
        "  --email <email>  Set the first admin email\n" +
        "  --jobs-only      Only set up the background jobs\n" +
        "  --help           Show this help\n" +
        "  Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL, JOBS_PROJECT_URL\n"
    );
    process.exit(0);
  }

  return { email, jobsOnly };
}

async function resolveEmail(email) {

  if (email === null) {
    email = process.env.SETUP_EMAIL;
  }

  if (email === null || email === undefined) {
    if (process.stdin.isTTY) {
      const rl = createInterface({ input, output });
      try {
        email = await rl.question("Email address of the first admin: ");
      } finally {
        rl.close();
      }
    } else {
      process.stderr.write(
        "Usage: node scripts/setup.mjs [--email <email>] [<email>]\n" +
          "  --email <email>  Set the first admin email\n" +
          "  Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL\n"
      );
      process.exit(2);
    }
  }

  email = email.trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    process.stderr.write("setup: invalid email address\n");
    process.exit(2);
  }

  return email;
}

function resolveConfig({ needDb = true } = {}) {
  let url = process.env.SUPABASE_URL;
  let key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let db = process.env.DATABASE_URL;

  if (!url || !key || (needDb && !db)) {
    try {
      const out = execFileSync("supabase", ["status", "-o", "env"], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const lines = out.toString().split("\n");
      for (const line of lines) {
        const m = line.match(/^(\w+)=(.*)$/);
        if (!m) continue;
        const name = m[1];
        let value = m[2];
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        }
        if (name === "API_URL" && !url) url = value;
        if (name === "SERVICE_ROLE_KEY" && !key) key = value;
        if (name === "DB_URL" && !db) db = value;
      }
    } catch {
      // ignore failure
    }
  }

  const missing = [];
  if (!url) missing.push("SUPABASE_URL");
  if (!key) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (needDb && !db) missing.push("DATABASE_URL");

  if (missing.length > 0) {
    process.stderr.write(
      `setup: missing ${missing.join(", ")}. Set them, or start the local stack (supabase start) so they can be read from "supabase status".\n`
    );
    process.exit(2);
  }

  url = url.replace(/\/+$/, "");

  return { url, key, db };
}

async function api(url, key, method, path, body) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "content-type": "application/json",
  };

  const opts = { method, headers };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }

  const res = await fetch(`${url}${path}`, opts);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }

  return { status: res.status, json };
}

function jobsUrl(url) {
  if (process.env.JOBS_PROJECT_URL) return process.env.JOBS_PROJECT_URL.trim().replace(/\/+$/, "");
  const host = new URL(url).hostname;
  return ["127.0.0.1", "localhost", "[::1]"].includes(host) ? LOCAL_JOBS_URL : url;
}

async function setUpJobs(url, key) {
  process.stdout.write("setup: setting up background jobs\n");
  const target = jobsUrl(url);
  const res = await api(url, key, "POST", "/rest/v1/rpc/background_jobs_setup", { p_project_url: target });
  if (res.status !== 200 || res.json?.ok !== true) {
    fail(`background jobs were not set up: ${res.status} ${res.json?.message || JSON.stringify(res.json)}`);
  }
  const { on = [], off = [] } = res.json;
  process.stdout.write(`setup: background jobs call ${target}. ${on.length} on, ${off.length} off.\n`);
  if (off.length > 0) process.stdout.write(`setup: off until you turn them on: ${off.join(", ")}\n`);
}

async function main() {
  const args = parseArgs();
  if (args.jobsOnly) {
    const { url, key } = resolveConfig({ needDb: false });
    await setUpJobs(url, key);
    return;
  }
  const email = await resolveEmail(args.email);
  const { url, key, db } = resolveConfig();

  // Step 1: Create or verify first admin user
  process.stdout.write("setup: checking first admin user\n");
  let existing = false;

  const getRes = await api(url, key, "GET", `/auth/v1/admin/users/${OWNER_ID}`);

  if (getRes.status === 200) {
    const userEmail = (getRes.json.email || "").toLowerCase();
    if (userEmail === email) {
      existing = true;
      process.stdout.write("setup: first admin already exists\n");
    } else {
      fail("this install already has a first admin. Setup runs once and will not change it.");
    }
  } else if (getRes.status === 404) {
    process.stdout.write("setup: creating first admin user\n");
    const postRes = await api(url, key, "POST", "/auth/v1/admin/users", {
      id: OWNER_ID,
      email,
      email_confirm: true,
    });

    if ((postRes.status === 200 || postRes.status === 201) && postRes.json.id === OWNER_ID) {
      // ok
    } else if ((postRes.status === 200 || postRes.status === 201) && postRes.json.id !== OWNER_ID) {
      fail("the Auth server ignored the fixed id. Delete the user it just created and report this.");
    } else if (
      (postRes.status === 422 || postRes.status === 400 || postRes.status === 409) &&
      /already|exists|registered/i.test(JSON.stringify(postRes.json))
    ) {
      fail(
        `a user with ${email} already exists with a different id (created by hand?). Delete that user in Supabase Auth, then run this command again.`
      );
    } else {
      const msg =
        postRes.json.msg ||
        postRes.json.message ||
        postRes.json.error_description ||
        JSON.stringify(postRes.json);
      fail(`create user failed: ${postRes.status} ${msg}`);
    }
  } else {
    const msg =
      getRes.json.msg ||
      getRes.json.message ||
      getRes.json.error_description ||
      JSON.stringify(getRes.json);
    fail(`get user failed: ${getRes.status} ${msg}`);
  }

  // Step 2: Bootstrap owner
  process.stdout.write("setup: bootstrapping owner\n");
  const bootRes = await api(url, key, "POST", "/rest/v1/rpc/bootstrap_owner", {
    p_email: email,
  });

  if (bootRes.status === 200) {
    // ok
  } else if (existing && /owner already set/i.test(JSON.stringify(bootRes.json))) {
    process.stdout.write("setup: owner already set for this admin, nothing to change\n");
  } else {
    const msg =
      bootRes.json.message ||
      bootRes.json.msg ||
      bootRes.json.error_description ||
      JSON.stringify(bootRes.json);
    fail(`bootstrap owner failed: ${bootRes.status} ${msg}`);
  }

  // Step 3: Run seed SQL
  process.stdout.write("setup: running seed SQL\n");
  try {
    execFileSync("psql", [db, "-v", "ON_ERROR_STOP=1", "-q", "-f", seedPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    if (e.code === "ENOENT") {
      fail("psql was not found. Install the PostgreSQL client, then run this command again (it is safe to repeat).");
    }
    const stderrText = (e.stderr || "").toString().slice(0, 500);
    fail(`seed SQL failed: ${stderrText || e.message}`);
  }

  // Step 4: Verify default project
  process.stdout.write("setup: verifying default project\n");
  const verifyRes = await api(
    url,
    key,
    "GET",
    "/rest/v1/app_settings?key=eq.default_project_id&select=value"
  );

  if (verifyRes.status === 200 && Array.isArray(verifyRes.json) && verifyRes.json.length > 0) {
    // ok
  } else {
    fail("the default project was not created by supabase/seed.sql");
  }

  // Step 5: Background jobs
  await setUpJobs(url, key);

  // Step 6: Done
  process.stdout.write(`setup: done. First admin and owner: ${email}\n`);
  process.stdout.write(`setup: user id: ${OWNER_ID}\n`);
  process.stdout.write("setup: sign in at /login with that address and the one-time code from the email.\n");
  process.stdout.write(
    "setup: agents: nothing wakes an agent yet. After you sign in, add one under Agents, choose your chief of staff agent on the Escalations screen (it answers blocked tasks), then turn on agent wake-ups.\n",
  );
}

main().catch((e) => {
  process.stderr.write(`setup: ${e.message}\n`);
  process.exit(1);
});
