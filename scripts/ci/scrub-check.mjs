#!/usr/bin/env node
// Public scrub check: fail if a credential or real personal/project identifier is committed.
// It runs on every push and pull request in this repository and needs no secrets and no network.
// The patterns are generic on purpose: they catch keys, tokens, real e-mail addresses and real
// Supabase project refs, and they hold the migrations to placeholder UUIDs. Use example.com /
// example.org addresses (the maintainer contact in SECURITY.md and CODE_OF_CONDUCT.md is the one
// exception) and `00000000-0000-...` UUIDs in code, docs, fixtures and migrations.
// Usage: node scripts/ci/scrub-check.mjs [dir=.]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UUID = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", ".vercel"]);
const BINARY = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|pdf|zip|gz|tgz)$/i;

// Published maintainer contact, allowed only in the two files that list it. Assembled at runtime so
// this file passes its own check.
const MAINTAINER_CONTACT = ["security", "cloudbeast.io"].join("@");
const CONTACT_FILES = new Set(["SECURITY.md", "CODE_OF_CONDUCT.md"]);

// Each rule: id, which files it applies to (default: all text files), and a matcher returning hits.
export const RULES = [
  { id: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{40,}/g },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\./g },
  { id: "api-key", re: /\b(sk-[A-Za-z0-9_-]{20,}|sbp_[a-f0-9]{30,}|sb_secret_[A-Za-z0-9_-]{10,}|sb_publishable_[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[bap]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g },
  { id: "google-oauth-client-id", re: /\b\d{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com\b/g },
  { id: "vercel-id", re: /\b(team|prj)_[A-Za-z0-9]{20,}\b/g },
  { id: "supabase-project-ref", re: /\b(?!your-project-ref)[a-z]{20}\.supabase\.co\b/g },
  { id: "email", test: (t, rel) => (t.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g) || []).filter((e) => !/@(example\.(com|org|net)|users\.noreply\.github\.com)$/i.test(e) && !(e === MAINTAINER_CONTACT && CONTACT_FILES.has(rel))) },
  // Schema and seed files ship to every install: only the nil-prefixed placeholder UUID shape is allowed.
  { id: "non-placeholder-uuid", files: /^supabase\/(migrations\/.*\.sql|seed\.sql)$/, test: (t) => (t.match(UUID) || []).filter((u) => !/^00000000-0000-/.test(u)) },
];

export function scanText(rel, text) {
  const hits = [];
  for (const r of RULES) {
    if (r.files && !r.files.test(rel)) continue;
    const m = r.test ? r.test(text, rel) : text.match(r.re) || [];
    if (m.length) hits.push({ id: r.id, count: m.length, sample: [...new Set(m)].slice(0, 3).map((s) => (s.length > 24 ? s.slice(0, 12) + "..." : s)) });
  }
  return hits;
}

export function scanTree(dir) {
  const out = [];
  let files = 0;
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p); continue; }
      if (!e.isFile() || BINARY.test(e.name)) continue;
      files++;
      const rel = path.relative(dir, p).split(path.sep).join("/");
      for (const h of scanText(rel, fs.readFileSync(p, "utf8"))) out.push({ file: rel, ...h });
    }
  })(dir);
  return { files, violations: out };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] || ".");
  if (!fs.existsSync(dir)) { console.error(`scrub-check: ${dir} not found`); process.exit(2); }
  const { files, violations } = scanTree(dir);
  for (const v of violations) console.error(`SCRUB FAIL ${v.file}: ${v.id} x${v.count} e.g. ${JSON.stringify(v.sample)}`);
  console.log(`scrub-check: scanned ${files} files, ${violations.length} violation(s)`);
  process.exit(violations.length ? 1 : 0);
}
