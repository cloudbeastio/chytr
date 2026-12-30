#!/usr/bin/env node
// Guarded upgrade for a self-hosted install: one command that checks the target, applies the
// release migrations, brings up the matching Edge Functions and checks the result.
//
// Local or throwaway stacks only. A production install is upgraded by a person following
// docs/cockpit/self-host/upgrading.md. Agents may run this command; they may not run the manual steps.
//
// Usage:  node scripts/upgrade.mjs [--dry-run] [--log-dir <dir>] [--throwaway-ref <ref>]
//
// Targets it accepts:
//   - the local Supabase stack of this folder: "supabase status" reports a database and an API on
//     loopback, and the running database container carries this folder's project_id and publishes
//     that port;
//   - a hosted project, only when this folder is linked to it AND its ref is passed as
//     --throwaway-ref for this run.
// It refuses everything else, and there is no force flag: a linked project that is not marked
// throwaway, a database URL in the environment that is not loopback, a stack that is not this
// folder's, and a short list of project refs that are never a target (kept as hashes below).
// The target is checked again right before every step that writes; if it changed, the run stops.
//
// What it runs. Local: "supabase db push --local", then "supabase stop" and "supabase start" (a local
// stack serves the functions from this folder, and the restart picks up config.toml; data volumes
// are kept). Hosted throwaway: "supabase db push", then "supabase functions deploy".
// "supabase functions deploy" against a hosted project is not yet tested.
//
// Then the background jobs. Local: the database stores the address it calls Edge Functions on, makes its
// job secret if it has none, and creates the jobs this release adds. A job you switched on or off stays
// that way. Hosted: the run prints the command that does the same.
//
// Log: one JSON line per step in upgrade-logs/upgrade-<UTC time>.log (target, versions from and to,
// each command, result, time). The log and the output never hold keys, passwords or connection strings.
//
// Needs:  Node 22+, the Supabase CLI, Docker and psql (local target).
// Exit:   0 upgraded or nothing to do, 1 a step failed, 2 bad usage, 3 target refused.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

// The API gateway's name on a local stack's own Docker network (127.0.0.1 there is the database itself).
const LOCAL_JOBS_URL = "http://api.supabase.internal:8000";
const HOSTED_JOBS_STEP = "SUPABASE_URL=<project url> SUPABASE_SERVICE_ROLE_KEY=<key> node scripts/setup.mjs --jobs-only";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// sha256 of project refs that are never an upgrade target, marked throwaway or not.
const ALWAYS_REFUSED_REF_SHA256 = [
  "4edda4233a6150558dcc6c5dc74324c84498f1b1afa6d6a73d677dc1a0ae1f96",
  "95eec9db17bf0f02b837c221aca6129205b58184b1764c5586b0808c8ab609b2",
];

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function isLoopbackHost(host) {
  const h = String(host ?? "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function redact(text, secrets) {
  let out = String(text ?? "");
  for (const s of secrets ?? []) {
    if (s && s.length >= 6) {
      out = out.split(s).join("[redacted]");
      out = out.split(encodeURIComponent(s)).join("[redacted]");
    }
  }
  out = out.replace(/(\w+:\/\/)([^:@/]+):([^@/]+)@/g, "$1[redacted]@");
  out = out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[redacted]");
  out = out.replace(/\bsb_(secret|publishable)_[A-Za-z0-9_-]+/g, "[redacted]");
  out = out.replace(/\b(password|apikey|api_key|secret|token)=\S+/gi, "$1=[redacted]");
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, "$1 [redacted]");
  return out;
}

function parseArgs(argv) {
  const args = argv;
  let throwawayRef = null;
  let dryRun = false;
  let logDir = null;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--throwaway-ref") {
      i++;
      if (i >= args.length) {
        const err = new Error("--throwaway-ref requires a value");
        err.usage = true;
        throw err;
      }
      throwawayRef = args[i];
    } else if (arg === "--log-dir") {
      i++;
      if (i >= args.length) {
        const err = new Error("--log-dir requires a value");
        err.usage = true;
        throw err;
      }
      logDir = args[i];
    } else {
      const err = new Error(`unknown argument: ${arg}`);
      err.usage = true;
      throw err;
    }
  }

  return { throwawayRef, dryRun, logDir, help };
}

function usage() {
  return [
    "Usage: node scripts/upgrade.mjs [options]",
    "",
    "Options:",
    "  --throwaway-ref <ref>  Target a hosted project marked throwaway for this run",
    "  --dry-run              Show what would be done, make no changes",
    "  --log-dir <dir>        Directory for log files",
    "  --help                 Show this help",
    "",
    "Exit codes: 0 upgraded, 1 step failed, 2 bad usage, 3 target refused",
  ].join("\n");
}

// staticOnly: the checks that need no running stack (config, link, environment). Used between
// "supabase stop" and "supabase start", when there is no stack to ask.
function checkTarget(opts, deps, { staticOnly = false } = {}) {
  const root = deps.root ?? ROOT;
  const configPath = join(root, "supabase", "config.toml");
  const configContent = deps.readFile(configPath);
  if (configContent === null) {
    return { ok: false, reason: "supabase/config.toml not found" };
  }

  const projectMatch = configContent.match(/^project_id\s*=\s*"([^"]+)"/m);
  if (!projectMatch) {
    return { ok: false, reason: "supabase/config.toml has no project_id" };
  }
  const projectId = projectMatch[1];

  if (ALWAYS_REFUSED_REF_SHA256.includes(sha256(projectId))) {
    return { ok: false, reason: "this folder is configured for a project that is never an upgrade target" };
  }

  const refPath = join(root, "supabase", ".temp", "project-ref");
  const refContent = deps.readFile(refPath);
  const linkedRef = refContent !== null ? refContent.trim() : null;

  if (linkedRef && ALWAYS_REFUSED_REF_SHA256.includes(sha256(linkedRef))) {
    return { ok: false, reason: "the linked project is never an upgrade target" };
  }

  if (opts.throwawayRef && ALWAYS_REFUSED_REF_SHA256.includes(sha256(opts.throwawayRef))) {
    return { ok: false, reason: "the linked project is never an upgrade target" };
  }

  const dbUrlVars = ["DATABASE_URL", "SUPABASE_DB_URL", "POSTGRES_URL"];
  for (const name of dbUrlVars) {
    const val = deps.env[name];
    if (val) {
      let parsed;
      try {
        parsed = new URL(val);
      } catch {
        return { ok: false, reason: `a database URL in the environment points at a remote host (${name})` };
      }
      if (!isLoopbackHost(parsed.hostname)) {
        return { ok: false, reason: `a database URL in the environment points at a remote host (${name})` };
      }
    }
  }

  if (linkedRef && linkedRef !== opts.throwawayRef) {
    return { ok: false, reason: "this folder is linked to a hosted project that is not marked throwaway for this run" };
  }

  if (opts.throwawayRef) {
    if (!/^[a-z]{20}$/.test(opts.throwawayRef)) {
      return { ok: false, reason: "the throwaway ref is not a project ref" };
    }
    if (linkedRef !== opts.throwawayRef) {
      return { ok: false, reason: "the throwaway ref is not the linked project" };
    }
    return {
      ok: true,
      mode: "hosted",
      projectId,
      linkedRef,
      dbHost: null,
      dbPort: null,
      apiUrl: `https://${linkedRef}.supabase.co`,
      secrets: [],
      dbUrl: null,
      anonKey: null,
    };
  }

  if (staticOnly) {
    return { ok: true, mode: "local", projectId, linkedRef: null, dbHost: null, dbPort: null, apiUrl: null, secrets: [], dbUrl: null, anonKey: null };
  }

  const statusResult = deps.run("supabase", ["status", "-o", "env"]);
  if (statusResult.status !== 0) {
    return { ok: false, reason: "the local stack of this folder is not running (supabase status failed)" };
  }

  const envLines = statusResult.stdout.split("\n").filter((l) => l.trim());
  const envMap = {};
  for (const line of envLines) {
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const name = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    envMap[name] = value;
  }

  if (!envMap.DB_URL || !envMap.API_URL) {
    return { ok: false, reason: "supabase status did not report DB_URL and API_URL" };
  }

  let dbUrlParsed, apiUrlParsed;
  try {
    dbUrlParsed = new URL(envMap.DB_URL);
  } catch {
    return { ok: false, reason: "the stack reported by supabase status is not on loopback" };
  }
  try {
    apiUrlParsed = new URL(envMap.API_URL);
  } catch {
    return { ok: false, reason: "the stack reported by supabase status is not on loopback" };
  }

  if (!isLoopbackHost(dbUrlParsed.hostname) || !isLoopbackHost(apiUrlParsed.hostname)) {
    return { ok: false, reason: "the stack reported by supabase status is not on loopback" };
  }

  const secrets = [];
  for (const [name, value] of Object.entries(envMap)) {
    if (/KEY|SECRET|PASSWORD|TOKEN|JWT/.test(name)) {
      secrets.push(value);
    }
  }
  secrets.push(envMap.DB_URL);
  if (dbUrlParsed.password) {
    secrets.push(dbUrlParsed.password);
  }

  const dbHost = dbUrlParsed.hostname;
  const dbPort = dbUrlParsed.port || "5432";
  const apiUrl = envMap.API_URL;
  const anonKey = envMap.ANON_KEY || null;

  const dockerResult = deps.run("docker", [
    "ps",
    "--filter",
    `label=com.supabase.cli.project=${projectId}`,
    "--filter",
    "name=supabase_db_",
    "--format",
    "{{.Names}}\t{{.Ports}}",
  ]);

  if (dockerResult.status !== 0) {
    return { ok: false, reason: "no running database container belongs to this folder's project_id" };
  }

  const expectedContainer = `supabase_db_${projectId}`;
  const dockerLines = dockerResult.stdout.split("\n").filter((l) => l.trim());
  let found = false;
  for (const line of dockerLines) {
    const parts = line.split("\t");
    if (parts[0] === expectedContainer) {
      found = true;
      const ports = parts[1] || "";
      if (!ports.includes(`:${dbPort}->5432/tcp`)) {
        return { ok: false, reason: "supabase status reports a database port that this folder's stack does not publish" };
      }
      break;
    }
  }

  if (!found) {
    return { ok: false, reason: "no running database container belongs to this folder's project_id" };
  }

  return {
    ok: true,
    mode: "local",
    projectId,
    linkedRef: null,
    dbHost,
    dbPort,
    apiUrl,
    secrets,
    dbUrl: envMap.DB_URL,
    anonKey,
  };
}

function releaseLine(name) {
  if (name === "00000000000000_baseline.sql") {
    return "baseline";
  }
  const m = name.match(/_release_v(\d+)_(\d+)_(\d+)/);
  if (m) {
    return `v${m[1]}.${m[2]}.${m[3]}`;
  }
  const digits = name.match(/^\d{14}/);
  return digits ? digits[0] : name;
}

function getDbEnv(dbUrl, baseEnv) {
  const parsed = new URL(dbUrl);
  return {
    ...baseEnv,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: parsed.username || "postgres",
    PGPASSWORD: parsed.password || "",
    PGDATABASE: parsed.pathname.slice(1) || "postgres",
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStamp(d) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function defaultDeps(root = ROOT) {
  const norm = (r) => ({
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error.message) : ""),
  });
  return {
    root,
    run(cmd, args, o) {
      return norm(spawnSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, env: o?.env ?? process.env }));
    },
    readFile(p) {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    listMigrations() {
      try {
        return readdirSync(join(root, "supabase", "migrations")).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
      } catch {
        return [];
      }
    },
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    print(line) {
      process.stdout.write(line + "\n");
    },
  };
}

async function runUpgrade(opts, deps = defaultDeps()) {
  const root = deps.root ?? ROOT;
  // With an injected writeLog (tests) nothing touches the filesystem.
  let logFilePath = "(injected log)";
  let writeLog = deps.writeLog;
  if (!writeLog) {
    const logDir = opts.logDir || join(root, "upgrade-logs");
    mkdirSync(logDir, { recursive: true });
    if (!existsSync(join(logDir, ".gitignore"))) {
      writeFileSync(join(logDir, ".gitignore"), "*\n");
    }
    logFilePath = join(logDir, `upgrade-${logStamp(deps.now())}.log`);
    writeLog = (line) => appendFileSync(logFilePath, line + "\n", { mode: 0o600 });
  }

  const target = checkTarget(opts, deps);
  const secrets = target.ok ? target.secrets : [];

  function logLine(step, command, result, ms, detail) {
    const entry = {
      time: deps.now().toISOString(),
      step,
      command,
      result,
      ms,
      detail: redact(detail || "", secrets),
    };
    writeLog(JSON.stringify(entry));
  }

  function print(line) {
    deps.print(redact(line, secrets));
  }

  if (!target.ok) {
    logLine("check target", null, "refused", null, target.reason);
    print(`upgrade: refused: ${target.reason}`);
    return 3;
  }

  const { mode, projectId, dbHost, dbPort, apiUrl, linkedRef, dbUrl, anonKey } = target;
  const targetFingerprint = `${mode}|${projectId}|${dbHost}|${dbPort}|${apiUrl}|${linkedRef}`;

  logLine("check target", null, "ok", null, `mode=${mode} projectId=${projectId} dbHost=${dbHost} dbPort=${dbPort} apiUrlHost=${new URL(apiUrl).hostname}`);
  print(`upgrade: target ${mode} ${projectId}`);

  const files = deps.listMigrations();
  if (files.length === 0) {
    logLine("versions", null, "failed", null, "no migration files found");
    print("upgrade: failed: versions: no migration files found");
    return 1;
  }

  let recorded = null;
  if (mode === "local") {
    const sql = "select version || '|' || coalesce(name,'') from supabase_migrations.schema_migrations order by version";
    const dbEnv = getDbEnv(dbUrl, deps.env);
    const psqlResult = deps.run("psql", ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { env: dbEnv });
    if (psqlResult.status !== 0) {
      logLine("read versions", "psql", "failed", null, psqlResult.stderr.slice(-2000));
      print("upgrade: failed: read versions: psql failed");
      return 1;
    }
    recorded = psqlResult.stdout.split("\n").filter((l) => l.trim()).map((l) => {
      const pipeIdx = l.indexOf("|");
      if (pipeIdx === -1) return { version: l, name: "" };
      return { version: l.slice(0, pipeIdx), name: l.slice(pipeIdx + 1) };
    });
  } else {
    logLine("read versions", null, "info", null, "recorded versions not read on a hosted target");
  }

  const lastFile = files[files.length - 1];
  const toVersion = releaseLine(lastFile);

  let fromVersion;
  if (mode === "local") {
    if (recorded.length === 0) {
      fromVersion = "empty database";
    } else {
      const highestRecorded = recorded[recorded.length - 1];
      const matchingFile = files.find((f) => f.slice(0, 14) === highestRecorded.version);
      if (matchingFile) {
        fromVersion = releaseLine(matchingFile);
      } else {
        fromVersion = highestRecorded.version;
      }
    }

    const fileVersions = new Set(files.map((f) => f.slice(0, 14)));
    const drift = recorded.filter((r) => !fileVersions.has(r.version));
    if (drift.length > 0) {
      const driftStr = drift.map((d) => d.version).join(", ");
      logLine("versions", null, "failed", null, `the database has recorded migrations that are not in this folder: ${driftStr}`);
      print(`upgrade: failed: versions: the database has recorded migrations that are not in this folder: ${driftStr.slice(0, 300)}`);
      return 1;
    }
  } else {
    fromVersion = "unknown";
  }

  let pending = [];
  if (mode === "local") {
    const recordedVersions = new Set(recorded.map((r) => r.version));
    pending = files.filter((f) => !recordedVersions.has(f.slice(0, 14)));
  }

  logLine("versions", null, "info", null, `from=${fromVersion} to=${toVersion} pending=${mode === "local" ? pending.join(",") || "none" : "not read"}`);
  print(`upgrade: versions ${fromVersion} -> ${toVersion}, ${pending.length} pending`);

  if (opts.dryRun) {
    const plan = [];
    if (mode === "local") {
      if (pending.length > 0) {
        plan.push("supabase db push --local --yes");
      }
      plan.push("supabase stop");
      plan.push("supabase start");
      plan.push("set up background jobs");
    } else {
      plan.push("supabase db push --yes");
      plan.push(`supabase functions deploy --project-ref ${linkedRef}`);
      plan.push(`then you run: ${HOSTED_JOBS_STEP}`);
    }
    logLine("dry-run", null, "skipped", null, `plan: ${plan.join("; ")}`);
    print(`upgrade: dry-run: ${plan.join("; ")}`);
    return 0;
  }

  const recheck = () => {
    const t = checkTarget(opts, deps);
    if (!t.ok) return { ok: false, reason: t.reason };
    const fp = `${t.mode}|${t.projectId}|${t.dbHost}|${t.dbPort}|${t.apiUrl}|${t.linkedRef}`;
    if (fp !== targetFingerprint) return { ok: false, reason: "target fingerprint changed" };
    return { ok: true, target: t };
  };

  // Step 4: Apply migrations
  const preApply = recheck();
  if (!preApply.ok) {
    logLine("apply migrations", null, "refused", null, `the target changed before: apply migrations (${preApply.reason})`);
    print(`upgrade: refused: the target changed before: apply migrations`);
    return 3;
  }
  logLine("check target", null, "ok", null, "unchanged before: apply migrations");

  if (mode === "local") {
    if (pending.length === 0) {
      logLine("apply migrations", null, "skipped", null, "no pending migrations");
    } else {
      const start = Date.now();
      const result = deps.run("supabase", ["db", "push", "--local", "--yes"]);
      const ms = Date.now() - start;
      const output = (result.stdout + result.stderr).slice(-2000);
      if (result.status !== 0) {
        logLine("apply migrations", "supabase db push --local --yes", "failed", ms, output);
        print(`upgrade: failed: apply migrations: ${output.slice(0, 300)}`);
        return 1;
      }
      logLine("apply migrations", "supabase db push --local --yes", "ok", ms, output);
      print("upgrade: applied migrations");
    }
  } else {
    const start = Date.now();
    const result = deps.run("supabase", ["db", "push", "--yes"]);
    const ms = Date.now() - start;
    const output = (result.stdout + result.stderr).slice(-2000);
    if (result.status !== 0) {
      logLine("apply migrations", "supabase db push --yes", "failed", ms, output);
      print(`upgrade: failed: apply migrations: ${output.slice(0, 300)}`);
      return 1;
    }
    logLine("apply migrations", "supabase db push --yes", "ok", ms, output);
    print("upgrade: applied migrations");
  }

  // Step 5: Edge Functions
  const preFunctions = recheck();
  if (!preFunctions.ok) {
    logLine("edge functions", null, "refused", null, `the target changed before: edge functions (${preFunctions.reason})`);
    print(`upgrade: refused: the target changed before: edge functions`);
    return 3;
  }
  logLine("check target", null, "ok", null, "unchanged before: edge functions");

  if (mode === "local") {
    const startStop = Date.now();
    const stopResult = deps.run("supabase", ["stop"]);
    const stopMs = Date.now() - startStop;
    if (stopResult.status !== 0) {
      logLine("edge functions", "supabase stop", "failed", stopMs, (stopResult.stdout + stopResult.stderr).slice(-2000));
      print(`upgrade: failed: edge functions: supabase stop failed`);
      return 1;
    }
    logLine("edge functions", "supabase stop", "ok", stopMs, "");

    // The stack is down, so only the folder itself can be checked before the start.
    const mid = checkTarget(opts, deps, { staticOnly: true });
    if (!mid.ok || mid.projectId !== projectId) {
      logLine("edge functions", null, "refused", null, `the target changed before: supabase start (${mid.ok ? "project_id changed" : mid.reason})`);
      print("upgrade: refused: the target changed before: supabase start. The local stack is stopped; run supabase start yourself once the folder is right.");
      return 3;
    }

    logLine("check target", null, "ok", null, "folder unchanged before: supabase start");

    const startStart = Date.now();
    const startResult = deps.run("supabase", ["start"]);
    const startMs = Date.now() - startStart;
    if (startResult.status !== 0) {
      logLine("edge functions", "supabase start", "failed", startMs, (startResult.stdout + startResult.stderr).slice(-2000));
      print(`upgrade: failed: edge functions: supabase start failed`);
      return 1;
    }
    logLine("edge functions", "supabase start", "ok", startMs, "");
    print("upgrade: restarted local stack");
  } else {
    const start = Date.now();
    const result = deps.run("supabase", ["functions", "deploy", "--project-ref", linkedRef]);
    const ms = Date.now() - start;
    const output = (result.stdout + result.stderr).slice(-2000);
    if (result.status !== 0) {
      logLine("edge functions", `supabase functions deploy --project-ref ${linkedRef}`, "failed", ms, output);
      print(`upgrade: failed: edge functions: ${output.slice(0, 300)}`);
      return 1;
    }
    logLine("edge functions", `supabase functions deploy --project-ref ${linkedRef}`, "ok", ms, output);
    print("upgrade: deployed functions");
  }

  // Step 6: Check result
  const preCheck = recheck();
  if (!preCheck.ok) {
    logLine("check result", null, "refused", null, `the target changed before: check result (${preCheck.reason})`);
    print(`upgrade: refused: the target changed before: check result`);
    return 3;
  }
  logLine("check target", null, "ok", null, "unchanged before: check result");

  if (mode === "local") {
    const sql = "select version || '|' || coalesce(name,'') from supabase_migrations.schema_migrations order by version";
    const dbEnv = getDbEnv(dbUrl, deps.env);
    const psqlResult = deps.run("psql", ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { env: dbEnv });
    if (psqlResult.status !== 0) {
      logLine("check result", "psql", "failed", null, psqlResult.stderr.slice(-2000));
      print("upgrade: failed: check result: psql failed");
      return 1;
    }
    const newRecorded = psqlResult.stdout.split("\n").filter((l) => l.trim()).map((l) => {
      const pipeIdx = l.indexOf("|");
      if (pipeIdx === -1) return { version: l, name: "" };
      return { version: l.slice(0, pipeIdx), name: l.slice(pipeIdx + 1) };
    });
    const newRecordedVersions = new Set(newRecorded.map((r) => r.version));
    const missing = files.filter((f) => !newRecordedVersions.has(f.slice(0, 14)));
    if (missing.length > 0) {
      logLine("check result", null, "failed", null, `migrations not recorded: ${missing.join(", ")}`);
      print(`upgrade: failed: check result: migrations not recorded`);
      return 1;
    }

    const probeUrl = `${apiUrl}/functions/v1/mcp`;
    let lastError = null;
    let lastStatus = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const resp = await deps.fetch(probeUrl, { method: "GET" });
        lastStatus = resp.status;
        lastError = null;
        if (resp.status < 500) {
          break;
        }
      } catch (e) {
        lastError = e;
      }
      if (attempt < 19) {
        if (deps.sleep) {
          await deps.sleep(3000);
        } else {
          await sleep(3000);
        }
      }
    }

    if (lastError || lastStatus === null || lastStatus >= 500) {
      logLine("check result", "probe functions", "failed", null, "Edge Functions did not come up");
      print("upgrade: failed: check result: Edge Functions did not come up");
      return 1;
    }
    logLine("check result", "probe functions", "ok", null, `status=${lastStatus}`);
  } else {
    logLine("check result", null, "skipped", null, "not checked on a hosted target");
  }

  // Step 7: Background jobs
  if (mode === "local") {
    const preJobs = recheck();
    if (!preJobs.ok) {
      logLine("background jobs", null, "refused", null, `the target changed before: background jobs (${preJobs.reason})`);
      print("upgrade: refused: the target changed before: background jobs");
      return 3;
    }
    const sql = `select r->>'ok' || '|' || jsonb_array_length(r->'created') || '|' || jsonb_array_length(r->'on') || '|' || jsonb_array_length(r->'off') from public.background_jobs_setup('${LOCAL_JOBS_URL}') r`;
    const start = Date.now();
    const result = deps.run("psql", ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { env: getDbEnv(preJobs.target.dbUrl, deps.env) });
    const ms = Date.now() - start;
    const m = /^true\|(\d+)\|(\d+)\|(\d+)$/.exec(result.stdout.trim());
    if (result.status !== 0 || !m) {
      logLine("background jobs", "background_jobs_setup", "failed", ms, (result.stdout + result.stderr).slice(-2000));
      print(`upgrade: failed: background jobs: ${(result.stderr || result.stdout).slice(0, 300)}`);
      return 1;
    }
    logLine("background jobs", "background_jobs_setup", "ok", ms, `created=${m[1]} on=${m[2]} off=${m[3]}`);
    print(`upgrade: background jobs: ${m[1]} created, ${m[2]} on, ${m[3]} off`);
  } else {
    logLine("background jobs", null, "skipped", null, `run: ${HOSTED_JOBS_STEP}`);
    print(`upgrade: background jobs are not set up on a hosted target. Run: ${HOSTED_JOBS_STEP}`);
  }

  // Step 8: Done
  const appliedCount = mode === "local" ? pending.length : 1;
  logLine("done", null, "ok", null, `from=${fromVersion} to=${toVersion} applied=${appliedCount}`);
  print(`upgrade: done. ${fromVersion} -> ${toVersion}. Log: ${logFilePath}`);
  return 0;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e.usage) {
      process.stderr.write(`upgrade: ${e.message}\n${usage()}\n`);
      process.exit(2);
    }
    throw e;
  }
  if (opts.help) {
    process.stdout.write(usage() + "\n");
    process.exit(0);
  }
  runUpgrade(opts).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`upgrade: failed: ${redact(e?.message ?? String(e), [])}\n`);
      process.exit(1);
    },
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main();
}

export { ALWAYS_REFUSED_REF_SHA256, sha256, isLoopbackHost, redact, parseArgs, checkTarget, runUpgrade, defaultDeps, main };
