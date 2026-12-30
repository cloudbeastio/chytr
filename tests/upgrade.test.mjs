import test from "node:test";
import assert from "node:assert/strict";
import {
  ALWAYS_REFUSED_REF_SHA256,
  sha256,
  isLoopbackHost,
  redact,
  parseArgs,
  checkTarget,
  runUpgrade,
} from "../scripts/upgrade.mjs";

const j = (...p) => p.join("");
// A release migration file name, assembled here so this file carries no migration file name itself.
const REL_VERSION = j("2030", "0101", "000000");
const REL_FILE = j(REL_VERSION, "_release_v0_1_6", ".sql");
const FAKE_JWT = j("ey", "J", "a".repeat(20), ".", "b".repeat(20), ".", "c".repeat(20));
const DB_PASS = j("pw", "-", "s3cr3t", "-", "value");
const DB_URL = j("postgresql://postgres:", DB_PASS, "@127.0.0.1:57322/postgres");
const REF_A = "abcdefghijklmnopqrst";
const REF_B = "tsrqponmlkjihgfedcba";

function makeDeps(over = {}) {
  const state = {
    projectId: "chytr-local",
    linkedRef: null,
    dbUrl: DB_URL,
    apiUrl: "http://127.0.0.1:57321",
    dockerPorts: "0.0.0.0:57322->5432/tcp",
    recorded: ["00000000000000|baseline"],
    files: ["00000000000000_baseline.sql", REL_FILE],
    env: {},
    statusFails: false,
    pushStatus: 0,
    onRun: null,
    ...over,
  };

  const calls = [];
  const logs = [];
  const prints = [];

  const deps = {
    readFile(p) {
      if (p.endsWith("config.toml")) {
        return state.projectId === null ? null : `project_id = "${state.projectId}"\n`;
      }
      if (p.endsWith("project-ref")) {
        return state.linkedRef;
      }
      return null;
    },
    listMigrations() {
      return state.files;
    },
    env: state.env,
    run(cmd, args, opts) {
      calls.push({ cmd, args });
      if (state.onRun) state.onRun(cmd, args);
      if (cmd === "supabase" && args[0] === "status" && args.includes("-o") && args.includes("env")) {
        if (state.statusFails) {
          return { status: 1, stdout: "", stderr: "not running" };
        }
        return {
          status: 0,
          stderr: "",
          stdout: `ANON_KEY="${FAKE_JWT}"\nAPI_URL="${state.apiUrl}"\nDB_URL="${state.dbUrl}"\nSERVICE_ROLE_KEY="${FAKE_JWT}x"\n`,
        };
      }
      if (cmd === "docker" && args[0] === "ps") {
        return {
          status: 0,
          stderr: "",
          stdout: `supabase_db_${state.projectId}\t${state.dockerPorts}\n`,
        };
      }
      if (cmd === "psql" && args.some((a) => a.includes("background_jobs_setup"))) {
        return state.jobsFail
          ? { status: 1, stdout: "", stderr: `ERROR: no job list at ${state.dbUrl}` }
          : { status: 0, stderr: "", stdout: "true|25|17|8\n" };
      }
      if (cmd === "psql") {
        return {
          status: 0,
          stderr: "",
          stdout: state.recorded.join("\n") + "\n",
        };
      }
      if (cmd === "supabase" && args[0] === "db" && args[1] === "push") {
        const missing = state.files.filter((f) => {
          const version = f.slice(0, 14);
          const name = f.slice(15, f.length - 4);
          return !state.recorded.some((r) => r === `${version}|${name}`);
        });
        for (const f of missing) {
          const version = f.slice(0, 14);
          const name = f.slice(15, f.length - 4);
          state.recorded.push(`${version}|${name}`);
        }
        return {
          status: state.pushStatus ?? 0,
          stdout: `Applying migration... connecting to ${state.dbUrl}`,
          stderr: "",
        };
      }
      if (cmd === "supabase" && args[0] === "stop") {
        return { status: 0, stdout: "ok", stderr: "" };
      }
      if (cmd === "supabase" && args[0] === "start") {
        return { status: 0, stdout: "ok", stderr: "" };
      }
      if (cmd === "supabase" && args[0] === "functions" && args[1] === "deploy") {
        return { status: 0, stdout: "ok", stderr: "" };
      }
      return { status: 127, stdout: "", stderr: "unexpected" };
    },
    fetch() {
      return Promise.resolve({ status: 401 });
    },
    sleep() {
      return Promise.resolve();
    },
    now() {
      return new Date("2026-12-27T22:00:00Z");
    },
    writeLog(line) {
      logs.push(line);
    },
    print(line) {
      prints.push(line);
    },
  };

  return { deps, calls, logs, prints, state };
}

function ran(calls, ...words) {
  const needle = words.join(" ");
  return calls.some((c) => [c.cmd, ...c.args].join(" ").includes(needle));
}

function wrote(calls) {
  return calls.some((c) => {
    if (c.cmd !== "supabase") return false;
    if (c.args[0] === "db" && c.args[1] === "push") return true;
    if (c.args[0] === "stop") return true;
    if (c.args[0] === "start") return true;
    if (c.args[0] === "functions" && c.args[1] === "deploy") return true;
    return false;
  });
}

test("isLoopbackHost: true for loopback addresses", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("LOCALHOST"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("[::1]"), true);
});

test("isLoopbackHost: false for non-loopback addresses", () => {
  assert.equal(isLoopbackHost("db.example.com"), false);
  assert.equal(isLoopbackHost("10.0.0.5"), false);
  assert.equal(isLoopbackHost("0.0.0.0"), false);
  assert.equal(isLoopbackHost(""), false);
});

test("redact removes secrets, credential URLs, JWTs, and password assignments", () => {
  const secrets = [DB_PASS, FAKE_JWT];
  const input = j(
    "password=",
    DB_PASS,
    " and url=",
    DB_URL,
    " and token=",
    FAKE_JWT,
    " and password=hunter22",
  );
  const out = redact(input, secrets);
  assert.ok(!out.includes(DB_PASS), "should not contain DB_PASS");
  assert.ok(!out.includes(FAKE_JWT), "should not contain FAKE_JWT");
  assert.ok(!out.includes("hunter22"), "should not contain hunter22");
  assert.ok(out.includes("127.0.0.1:57322"), "should still contain host:port");
});

test("parseArgs: empty array returns defaults", () => {
  const r = parseArgs([]);
  assert.equal(r.throwawayRef, null);
  assert.equal(r.dryRun, false);
  assert.equal(r.logDir, null);
  assert.equal(r.help, false);
});

test("parseArgs: parses --throwaway-ref, --dry-run, --log-dir", () => {
  const r = parseArgs(["--throwaway-ref", REF_A, "--dry-run", "--log-dir", "x"]);
  assert.equal(r.throwawayRef, REF_A);
  assert.equal(r.dryRun, true);
  assert.equal(r.logDir, "x");
  assert.equal(r.help, false);
});

test("parseArgs: --force throws with usage true", () => {
  assert.throws(() => parseArgs(["--force"]), (e) => {
    assert.equal(e.usage, true);
    return true;
  });
});

test("parseArgs: --throwaway-ref without value throws", () => {
  assert.throws(() => parseArgs(["--throwaway-ref"]), (e) => {
    assert.equal(e.usage, true);
    return true;
  });
});

test("checkTarget: accepts a local stack", () => {
  const { deps } = makeDeps();
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.mode, "local");
  assert.equal(r.dbPort, "57322");
});

test("checkTarget: refuses a remote database URL in the environment", () => {
  const remoteUrl = j("postgresql://postgres:", DB_PASS, "@db.example.com:5432/postgres");
  const { deps } = makeDeps({ env: { DATABASE_URL: remoteUrl } });
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /remote host/);
  assert.match(r.reason, /DATABASE_URL/);
  assert.ok(!r.reason.includes(DB_PASS), "reason must not contain password");
  assert.ok(!r.reason.includes("db.example.com"), "reason must not contain remote host");
});

test("checkTarget: refuses when supabase status reports a non-loopback database", () => {
  const remoteDbUrl = j("postgresql://postgres:", DB_PASS, "@10.1.2.3:5432/postgres");
  const { deps } = makeDeps({ dbUrl: remoteDbUrl });
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /loopback/);
});

test("checkTarget: refuses an unmarked linked project", () => {
  const { deps } = makeDeps({ linkedRef: REF_A });
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /not marked throwaway/);
});

test("checkTarget: refuses when linkedRef is set and throwawayRef does not match", () => {
  const { deps } = makeDeps({ linkedRef: REF_A });
  const r = checkTarget({ throwawayRef: REF_B }, deps);
  assert.equal(r.ok, false);
});

test("checkTarget: accepts a linked project marked throwaway", () => {
  const { deps } = makeDeps({ linkedRef: REF_A });
  const r = checkTarget({ throwawayRef: REF_A }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.mode, "hosted");
});

test("checkTarget: refuses a throwaway ref that is not the linked project", () => {
  const { deps } = makeDeps({ linkedRef: null });
  const r = checkTarget({ throwawayRef: REF_A }, deps);
  assert.equal(r.ok, false);
});

test("checkTarget: refuses refs on the never-list even when marked throwaway", () => {
  const refHash = sha256(REF_A);
  ALWAYS_REFUSED_REF_SHA256.push(refHash);
  try {
    const { deps: depsA } = makeDeps({ linkedRef: REF_A });
    const rA = checkTarget({ throwawayRef: REF_A }, depsA);
    assert.equal(rA.ok, false);
    assert.match(rA.reason, /never an upgrade target/);

    const { deps: depsB } = makeDeps({ projectId: REF_A, linkedRef: null });
    const rB = checkTarget({ throwawayRef: null }, depsB);
    assert.equal(rB.ok, false);
    assert.match(rB.reason, /never an upgrade target/);
  } finally {
    ALWAYS_REFUSED_REF_SHA256.pop();
  }
});

test("checkTarget: refuses when the running database container is not this folder's", () => {
  const { deps } = makeDeps({ dockerPorts: "0.0.0.0:54322->5432/tcp" });
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /does not publish/);
});

test("checkTarget: refuses when the local stack is not running", () => {
  const { deps } = makeDeps({ statusFails: true });
  const r = checkTarget({ throwawayRef: null }, deps);
  assert.equal(r.ok, false);
});

test("runUpgrade on a refused target returns 3 and runs nothing that writes", async () => {
  const { deps, calls } = makeDeps({ statusFails: true });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 3);
  assert.equal(wrote(calls), false);
});

test("runUpgrade local happy path returns 0 with correct command order", async () => {
  const { deps, calls, logs } = makeDeps();
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 0);
  assert.ok(ran(calls, "supabase", "db", "push", "--local", "--yes"), "should run db push --local --yes");
  assert.ok(ran(calls, "supabase", "stop"), "should run supabase stop");
  assert.ok(ran(calls, "supabase", "start"), "should run supabase start");
  assert.ok(!ran(calls, "supabase", "functions", "deploy"), "should not run functions deploy");

  const pushIdx = calls.findIndex((c) => c.cmd === "supabase" && c.args[0] === "db" && c.args[1] === "push");
  const stopIdx = calls.findIndex((c) => c.cmd === "supabase" && c.args[0] === "stop");
  const startIdx = calls.findIndex((c) => c.cmd === "supabase" && c.args[0] === "start");
  assert.ok(pushIdx < stopIdx, "db push before stop");
  assert.ok(stopIdx < startIdx, "stop before start");
  const jobsIdx = calls.findIndex((c) => c.cmd === "psql" && c.args.some((a) => a.includes("background_jobs_setup('http://api.supabase.internal:8000')")));
  assert.ok(jobsIdx > startIdx, "background jobs are set up after the restart");

  const allLogs = logs.join("\n");
  assert.ok(allLogs.includes("v0.1.6"), "log should mention v0.1.6");
  assert.ok(allLogs.includes("baseline"), "log should mention baseline");
});

test("runUpgrade --dry-run returns 0 and writes nothing", async () => {
  const { deps, calls } = makeDeps();
  const code = await runUpgrade({ throwawayRef: null, dryRun: true, logDir: null }, deps);
  assert.equal(code, 0);
  assert.equal(wrote(calls), false);
});

test("runUpgrade nothing pending returns 0 and does not run db push", async () => {
  const { deps, calls } = makeDeps({
    recorded: ["00000000000000|baseline", j(REL_VERSION, "|release_v0_1_6")],
  });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 0);
  assert.ok(!ran(calls, "supabase", "db", "push"), "db push should not run");
});

test("runUpgrade fails when the background jobs cannot be set up", async () => {
  const { deps, logs, prints } = makeDeps({ jobsFail: true });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 1);
  const all = logs.concat(prints).join("\n");
  assert.match(all, /failed: background jobs: ERROR: no job list/);
  assert.ok(!all.includes(DB_PASS), "the failure output must not carry the database password");
});

test("runUpgrade target changes between steps returns 3 and does not restart", async () => {
  const { deps, calls, logs, state } = makeDeps();
  state.onRun = (cmd, args) => {
    if (cmd === "supabase" && args[0] === "db" && args[1] === "push") {
      state.apiUrl = "http://127.0.0.1:59999";
    }
  };
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 3);
  assert.ok(!ran(calls, "supabase", "stop"), "supabase stop should not run");
  const allLogs = logs.join("\n");
  assert.match(allLogs, /target changed/);
});

test("runUpgrade target changes before first write returns 3 and db push not run", async () => {
  const { deps, calls, state } = makeDeps();
  let statusCount = 0;
  state.onRun = (cmd, args) => {
    if (cmd === "supabase" && args[0] === "status") {
      statusCount++;
      if (statusCount === 2) {
        state.dbUrl = j("postgresql://postgres:", DB_PASS, "@127.0.0.1:57999/postgres");
        state.dockerPorts = "0.0.0.0:57999->5432/tcp";
      }
    }
  };
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 3);
  assert.ok(!ran(calls, "supabase", "db", "push"), "db push should not run");
});

test("runUpgrade failed db push returns 1 and does not restart", async () => {
  const { deps, calls } = makeDeps({ pushStatus: 1 });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 1);
  assert.ok(!ran(calls, "supabase", "stop"), "supabase stop should not run");
});

test("runUpgrade drift returns 1 and writes nothing", async () => {
  const { deps, calls } = makeDeps({
    recorded: ["00000000000000|baseline", "20250101000000|hand_made"],
  });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 1);
  assert.equal(wrote(calls), false);
});

test("the log holds no secrets after happy path and after refusal", async () => {
  const { deps: deps1, logs: logs1, prints: prints1 } = makeDeps();
  await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps1);
  const all1 = logs1.concat(prints1).join("\n");
  assert.ok(!all1.includes(DB_PASS), "happy path log must not contain DB_PASS");
  assert.ok(!all1.includes(FAKE_JWT), "happy path log must not contain FAKE_JWT");
  assert.ok(!all1.includes("postgres:" + DB_PASS), "happy path log must not contain credential string");

  for (const line of logs1) {
    const parsed = JSON.parse(line);
    assert.ok("time" in parsed, "log line must have time key");
    assert.ok("step" in parsed, "log line must have step key");
    assert.ok("result" in parsed, "log line must have result key");
  }

  const remoteUrl = j("postgresql://postgres:", DB_PASS, "@db.example.com:5432/postgres");
  const { deps: deps2, logs: logs2, prints: prints2 } = makeDeps({ env: { DATABASE_URL: remoteUrl } });
  await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps2);
  const all2 = logs2.concat(prints2).join("\n");
  assert.ok(!all2.includes(DB_PASS), "refusal log must not contain DB_PASS");
  assert.ok(!all2.includes(FAKE_JWT), "refusal log must not contain FAKE_JWT");
  assert.ok(!all2.includes("postgres:" + DB_PASS), "refusal log must not contain credential string");

  for (const line of logs2) {
    const parsed = JSON.parse(line);
    assert.ok("time" in parsed, "refusal log line must have time key");
    assert.ok("step" in parsed, "refusal log line must have step key");
    assert.ok("result" in parsed, "refusal log line must have result key");
  }
});

test("runUpgrade hosted throwaway path returns 0 with correct commands", async () => {
  const { deps, calls, prints } = makeDeps({ linkedRef: REF_A });
  const code = await runUpgrade({ throwawayRef: REF_A, dryRun: false, logDir: null }, deps);
  assert.equal(code, 0);
  assert.match(prints.join("\n"), /setup\.mjs --jobs-only/, "a hosted run names the step it does not do");
  assert.ok(ran(calls, "supabase", "db", "push", "--yes"), "should run db push --yes");
  assert.ok(!ran(calls, "supabase", "db", "push", "--local"), "should not use --local flag");
  assert.ok(ran(calls, "supabase", "functions", "deploy", "--project-ref", REF_A), "should run functions deploy");
  assert.ok(!ran(calls, "supabase", "stop"), "supabase stop should not run");
});

test("a failed step prints and logs its output without the connection string", async () => {
  const { deps, logs, prints } = makeDeps({ pushStatus: 1 });
  const code = await runUpgrade({ throwawayRef: null, dryRun: false, logDir: null }, deps);
  assert.equal(code, 1);
  const all = logs.concat(prints).join("\n");
  assert.match(all, /Applying migration/);
  assert.ok(!all.includes(DB_PASS), "the failure output must not carry the database password");
  assert.ok(!all.includes(FAKE_JWT), "the failure output must not carry a key");
});

test("a linked project on the never-list is refused without a throwaway mark too", () => {
  ALWAYS_REFUSED_REF_SHA256.push(sha256(REF_B));
  try {
    const { deps } = makeDeps({ linkedRef: REF_B });
    const r = checkTarget({ throwawayRef: null }, deps);
    assert.equal(r.ok, false);
    assert.match(r.reason, /never an upgrade target/);
  } finally {
    ALWAYS_REFUSED_REF_SHA256.pop();
  }
});

test("redact removes a bearer token", () => {
  const out = redact(j("Authorization: Bearer ", "abc123", "def456", "ghi789"), []);
  assert.ok(!out.includes("def456"));
  assert.match(out, /Bearer \[redacted\]/);
});
