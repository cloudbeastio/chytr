// Unit tests for the CI scripts in scripts/ci. Planted values are assembled at runtime so this file
// itself passes the scrub check.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanText, scanTree } from "../scripts/ci/scrub-check.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const j = (...p) => p.join("");

test("scrub check flags credentials and real identifiers", () => {
  const cases = [
    ["jwt", j("ey", "J", "a".repeat(24), ".", "b".repeat(12), ".", "c".repeat(8))],
    ["api-key", j("sk", "-", "x".repeat(24))],
    ["api-key", j("ghp", "_", "A".repeat(36))],
    ["api-key", j("AK", "IA", "ABCDEFGHIJKLMNOP")],
    ["private-key", j("-----BEGIN ", "RSA PRIVATE KEY-----\n", "Q".repeat(64))],
    ["supabase-project-ref", j("abcdefghijklmnopqrst", ".supabase", ".co")],
    ["email", j("someone", "@", "realcompany", ".com")],
  ];
  for (const [id, text] of cases) {
    const hits = scanText("src/file.ts", `const v = "${text}";`).map((h) => h.id);
    assert.ok(hits.includes(id), `${id} not flagged in ${text.slice(0, 10)}...`);
  }
});

test("scrub check allows placeholders", () => {
  const ok = [
    j("owner", "@", "example", ".com"),
    j("your-project-ref", ".supabase", ".co"),
    "00000000-0000-4000-a000-000000000001",
    "ci-placeholder",
  ].join("\n");
  assert.deepEqual(scanText("supabase/migrations/00000000000000_baseline.sql", ok), []);
});

test("the maintainer contact is allowed only in SECURITY.md and CODE_OF_CONDUCT.md", () => {
  const contact = j("security", "@", "cloud", "beast", ".io");
  for (const f of ["SECURITY.md", "CODE_OF_CONDUCT.md"]) assert.deepEqual(scanText(f, `write to ${contact}.`), [], f);
  for (const f of ["README.md", "docs/SECURITY.md", "apps/cockpit/lib/x.ts"]) {
    assert.deepEqual(scanText(f, `write to ${contact}.`).map((h) => h.id), ["email"], f);
  }
  // any other address in those two files is still flagged
  assert.deepEqual(scanText("SECURITY.md", j("someone", "@", "cloud", "beast", ".io")).map((h) => h.id), ["email"]);
  assert.match(fs.readFileSync(path.join(root, "SECURITY.md"), "utf8"), new RegExp(contact.replace(".", "\\.")));
  assert.match(fs.readFileSync(path.join(root, "CODE_OF_CONDUCT.md"), "utf8"), new RegExp(contact.replace(".", "\\.")));
});

test("migrations may only carry placeholder UUIDs; app code is not held to that", () => {
  const real = j("123e4567", "-e89b-42d3-a456-", "426614174000");
  assert.deepEqual(scanText("supabase/migrations/00000000000000_baseline.sql", real).map((h) => h.id), ["non-placeholder-uuid"]);
  assert.deepEqual(scanText("supabase/seed.sql", real).map((h) => h.id), ["non-placeholder-uuid"]);
  assert.deepEqual(scanText("apps/cockpit/lib/x.ts", real), []);
});

test("scrub check walks a tree and skips dependency and build dirs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scrub-"));
  fs.mkdirSync(path.join(tmp, "node_modules/pkg"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "node_modules/pkg/index.js"), j("x", "@", "realcompany", ".com"));
  fs.writeFileSync(path.join(tmp, "ok.md"), "nothing here");
  assert.equal(scanTree(tmp).violations.length, 0);
  fs.writeFileSync(path.join(tmp, "bad.md"), j("x", "@", "realcompany", ".com"));
  assert.deepEqual(scanTree(tmp).violations.map((v) => v.file), ["bad.md"]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("this repository passes its own scrub check", () => {
  const { violations } = scanTree(root);
  assert.deepEqual(violations, []);
});

test("smoke config matches the migrations and names only generic objects", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "scripts/ci/smoke-config.json"), "utf8"));
  const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files[0], path.basename(cfg.baselineFile));
  for (const f of files) assert.match(f, /^\d{14}_[a-z0-9_]+\.sql$/);
  assert.ok(cfg.functionSchemas.includes("public"));
  assert.ok(cfg.anonExecuteAllowlist.length > 0);
  assert.match(cfg.installOwner, /^00000000-0000-/);
  for (const t of cfg.emptyTables) assert.match(t, /^[a-z_]+\.[a-z_]+$/);
});

test("CI workflows need no secrets", () => {
  const wf = path.join(root, ".github/workflows");
  for (const f of fs.readdirSync(wf)) {
    const text = fs.readFileSync(path.join(wf, f), "utf8");
    assert.doesNotMatch(text, /secrets\./, `${f} references a secret`);
    assert.doesNotMatch(text, /pull_request_target/, `${f} uses pull_request_target`);
  }
});
