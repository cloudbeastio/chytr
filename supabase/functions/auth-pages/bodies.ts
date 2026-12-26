/**
 * Embedded auth HTML (sync with web/public-auth when editing pages).
 * Storage bucket not used — see README.
 * All fetch/navigation URLs use location.origin so the custom domain
 * (example.com) is always preserved. CB_SUPABASE_ANON is still
 * injected for REST API key headers.
 */

import { SAFE_NEXT_URL_JS } from "./safeNext.ts";
import { brand, THEME_HEAD, THEME_HEAD_SESSION } from "./theme.ts";

/** Brand row only (sign-in, consent, legacy tokens). */
const HEADER_CONSOLE = `
  <header class="cb-header">
    <div class="max-w-5xl mx-auto px-4 py-3 flex items-center gap-3">
      ${brand()}
    </div>
  </header>`;

/** Account / integrations: email + sign out + cross-app nav */
const HEADER_ACCOUNT_APP = `
  <header class="cb-header">
    <div class="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
      <div class="flex items-center gap-3">
        ${brand()}
      </div>
      <div class="text-right text-sm">
        <div id="hdrEmail" class="text-gray-300"></div>
        <button type="button" id="hdrSignOut" class="text-xs text-gray-500 hover:text-red-400 mt-0.5">Sign out</button>
      </div>
    </div>
    <div class="max-w-5xl mx-auto px-4 pb-3 text-xs text-gray-500 flex flex-wrap gap-x-3 gap-y-1 items-center">
      <button type="button" id="crumbHome" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Home</button>
      <span class="text-gray-600">·</span>
      <button type="button" id="crumbCockpit" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Cockpit</button>
      <span class="text-gray-600">·</span>
      <button type="button" id="crumbVoice" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Voice</button>
      <span class="mx-1 text-gray-600">›</span>
      <span class="text-gray-400">Account</span>
    </div>
  </header>`;

const TAILWIND = THEME_HEAD;
/** Session-bearing pages: may switch to light via user_metadata.cockpit_theme. */
const TAILWIND_SESSION = THEME_HEAD_SESSION;

export const HTML_SIGNIN = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in · Chytr</title>
  ${TAILWIND}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${HEADER_CONSOLE}
  <div class="max-w-md mx-auto px-4 py-16">
    <div class="bg-gray-900 border border-gray-800 rounded-2xl p-8 shadow-xl">
      <h1 class="text-2xl font-bold text-white mb-1">Sign in</h1>
      <p class="text-gray-400 text-sm mb-6">We'll email you a one-time code.</p>

      <div id="step1">
        <label class="block text-sm text-gray-300 mb-1">Email</label>
        <input type="email" id="email" autocomplete="username" placeholder="you@example.com"
          class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm" />
        <button type="button" id="btnSend"
          class="mt-4 w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg py-2.5 text-sm transition-colors">
          Send code
        </button>
        <div id="e1" class="mt-3 text-red-400 text-sm"></div>
      </div>

      <div id="step2" style="display:none">
        <div class="flex items-center gap-2 mb-5 text-emerald-400 text-sm bg-emerald-900/30 border border-emerald-800 rounded-lg px-3 py-2">
          <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
          Code sent — check your email.
        </div>
        <label class="block text-sm text-gray-300 mb-1">6-digit code</label>
        <input type="text" id="otp" autocomplete="one-time-code" placeholder="000000" inputmode="numeric"
          class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm tracking-widest text-center text-lg" />
        <button type="button" id="btnVerify"
          class="mt-4 w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg py-2.5 text-sm transition-colors">
          Verify
        </button>
        <div id="e2" class="mt-3 text-red-400 text-sm"></div>
        <button type="button" id="resend" class="mt-3 text-indigo-400 hover:text-indigo-300 text-sm w-full text-center">
          ← Use a different email
        </button>
      </div>
    </div>
  </div>
  <script>
    (function () {
      var qs = new URLSearchParams(location.search);
      // H7: \`next\` is attacker-controllable — same-origin http(s) only (see ./safeNext.ts).
      ${SAFE_NEXT_URL_JS}
      var next = safeNextUrl(
        qs.get("next"),
        location.origin,
        location.origin + "/functions/v1/auth-pages?page=account"
      );
      function err1(msg) { document.getElementById("e1").textContent = msg; }
      function err2(msg) { document.getElementById("e2").textContent = msg; }
      function emailVal() { return (document.getElementById("email").value || "").trim(); }
      function showStep2() {
        document.getElementById("step1").style.display = "none";
        document.getElementById("step2").style.display = "block";
        document.getElementById("otp").focus();
      }
      function showStep1() {
        document.getElementById("step2").style.display = "none";
        document.getElementById("step1").style.display = "block";
      }
      function authFetch(action, extra) {
        var payload = Object.assign({ action: action }, extra);
        return fetch(location.origin + "/functions/v1/auth-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }
      function sendCode() {
        err1("");
        var email = emailVal();
        if (!email) { err1("Enter your email."); return; }
        document.getElementById("btnSend").disabled = true;
        authFetch("send_email_otp", { email: email })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (x) {
            if (!x.ok) { err1(x.j.error || "Failed to send code."); return; }
            showStep2();
          })
          .catch(function (e) { err1(e.message || "Network error."); })
          .finally(function () { document.getElementById("btnSend").disabled = false; });
      }
      document.getElementById("btnSend").onclick = sendCode;
      document.getElementById("email").onkeydown = function (e) { if (e.key === "Enter") sendCode(); };
      document.getElementById("resend").onclick = function () { showStep1(); };
      document.getElementById("btnVerify").onclick = function () {
        err2("");
        document.getElementById("btnVerify").disabled = true;
        authFetch("verify_email_otp", { email: emailVal(), token: (document.getElementById("otp").value || "").trim() })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (x) {
            if (!x.ok) { err2(x.j.error || "Invalid code."); return; }
            sessionStorage.setItem("access_token", x.j.access_token);
            sessionStorage.setItem("refresh_token", x.j.refresh_token || "");
            location.href = next;
          })
          .catch(function (e) { err2(e.message || "Network error."); })
          .finally(function () { document.getElementById("btnVerify").disabled = false; });
      };
      document.getElementById("otp").onkeydown = function (e) { if (e.key === "Enter") document.getElementById("btnVerify").click(); };
    }());
  </script>
</body>
</html>`;

export const HTML_TOKENS = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API Tokens · Chytr</title>
  ${TAILWIND_SESSION}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${HEADER_CONSOLE}
  <div class="max-w-3xl mx-auto px-4 py-10">
    <div id="gate" class="text-red-400 text-sm mb-4"></div>
    <section id="main" style="display:none">
      <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
        <h2 class="text-lg font-semibold text-white mb-4">Issue new token</h2>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="block text-xs text-gray-400 mb-1">Name</label>
            <input id="name" type="text" placeholder="e.g. Cursor CLI"
              class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <div>
            <label class="block text-xs text-gray-400 mb-1">TTL</label>
            <select id="ttl"
              class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
              <option>1h</option><option>24h</option><option selected>7d</option><option>30d</option><option>forever</option>
            </select>
          </div>
        </div>
        <div class="mt-4">
          <div class="flex items-center justify-between mb-2">
            <label class="block text-xs text-gray-400">Scopes</label>
            <button type="button" id="toggleAll" class="text-xs text-indigo-400 hover:text-indigo-300 transition-colors">Select all</button>
          </div>
          <div id="scopeGrid" class="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5"></div>
        </div>
        <button id="issue"
          class="mt-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
          Create token
        </button>
        <pre id="once" style="display:none"
          class="mt-4 bg-gray-800 border border-gray-700 text-emerald-400 text-xs rounded-lg px-4 py-3 overflow-auto whitespace-pre-wrap break-all"></pre>
      </div>

      <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-lg font-semibold text-white">Active tokens</h2>
          <button id="reload" class="text-indigo-400 hover:text-indigo-300 text-sm transition-colors">Refresh</button>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-400 border-b border-gray-800">
                  <th class="pb-2 font-medium">Prefix</th>
                  <th class="pb-2 font-medium">Name</th>
                  <th class="pb-2 font-medium">Scopes</th>
                  <th class="pb-2 font-medium">Expires</th>
                  <th class="pb-2"></th>
                </tr>
              </thead>
              <tbody id="rows" class="divide-y divide-gray-800"></tbody>
          </table>
        </div>
      </div>

      <div id="revokedSection" style="display:none" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl opacity-60">
        <h2 class="text-base font-semibold text-gray-400 mb-4">Revoked tokens</h2>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-500 border-b border-gray-800">
                  <th class="pb-2 font-medium">Prefix</th>
                  <th class="pb-2 font-medium">Name</th>
                  <th class="pb-2 font-medium">Scopes</th>
                  <th class="pb-2 font-medium">Revoked</th>
                </tr>
              </thead>
              <tbody id="revokedRows" class="divide-y divide-gray-800"></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>
  <script>
    const tok = () => sessionStorage.getItem("access_token");
    function authUiUrl(page) {
      return location.origin + "/functions/v1/auth-pages?page=" + encodeURIComponent(page);
    }
    async function init() {
      if (!tok()) {
        document.getElementById("gate").innerHTML =
          'No session — <a href="' + authUiUrl("signin") + '" class="underline text-indigo-400">Sign in</a>.';
        return;
      }
      document.getElementById("main").style.display = "block";
      await Promise.all([buildGrid(), load()]);
    }
    async function load() {
      const r = await fetch(location.origin + "/functions/v1/auth-pat", {
        headers: { Authorization: "Bearer " + tok() },
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "list failed");
      const all = j.tokens || [];
      const active = all.filter(function(t) { return !t.revoked_at; });
      const revoked = all.filter(function(t) { return !!t.revoked_at; });

      const tb = document.getElementById("rows");
      tb.innerHTML = "";
      for (const t of active) {
        const tr = document.createElement("tr");
        tr.className = "text-gray-300";
        const cells = [t.token_prefix || "", t.name || "—", (t.scopes || []).join(", "), t.expires_at ? new Date(t.expires_at).toLocaleDateString() : "never"];
        cells.forEach(function(txt) {
          const td = document.createElement("td");
          td.className = "py-2.5 pr-4";
          td.textContent = txt;
          tr.appendChild(td);
        });
        const tdAct = document.createElement("td");
        tdAct.className = "py-2.5 text-right";
        const btn = document.createElement("button");
        btn.setAttribute("data-id", t.id);
        btn.textContent = "Revoke";
        btn.className = "text-red-400 hover:text-red-300 text-xs transition-colors";
        tdAct.appendChild(btn);
        tr.appendChild(tdAct);
        tb.appendChild(tr);
      }
      if (active.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.className = "py-4 text-gray-500 text-sm text-center";
        td.textContent = "No active tokens.";
        tr.appendChild(td);
        tb.appendChild(tr);
      }
      tb.querySelectorAll("button[data-id]").forEach(function(b) {
        b.onclick = async function() {
          const id = b.getAttribute("data-id");
          await fetch(location.origin + "/functions/v1/auth-pat", {
            method: "POST",
            headers: { Authorization: "Bearer " + tok(), "Content-Type": "application/json" },
            body: JSON.stringify({ op: "revoke", id }),
          });
          await load();
        };
      });

      const rSec = document.getElementById("revokedSection");
      const rTb = document.getElementById("revokedRows");
      rTb.innerHTML = "";
      if (revoked.length > 0) {
        rSec.style.display = "block";
        for (const rv of revoked) {
          const rtr = document.createElement("tr");
          rtr.className = "text-gray-500";
          const rcells = [rv.token_prefix || "", rv.name || "—", (rv.scopes || []).join(", "), rv.revoked_at ? new Date(rv.revoked_at).toLocaleDateString() : ""];
          rcells.forEach(function(txt) {
            const rtd = document.createElement("td");
            rtd.className = "py-2 pr-4";
            rtd.textContent = txt;
            rtr.appendChild(rtd);
          });
          rTb.appendChild(rtr);
        }
      } else {
        rSec.style.display = "none";
      }
    }
    // Scope checkboxes render from public.pat_allowed_scopes_list() — the DB
    // validator (_pat_allowed_scopes) is the single source of truth, so this
    // UI can never drift from it. Grouping is display-only, keyed on the
    // scope's first segment; unknown families land under "Other".
    var SCOPE_GROUP_OF = {
      contacts: "CRM", accounts: "CRM", deals: "CRM", projects: "CRM", products: "CRM",
      activities: "Signals", mentions: "Signals", rag: "Signals", voice: "Signals", skills: "Signals",
      campaigns: "Workflow", approvals: "Workflow", cockpit: "Workflow",
      tasks: "Workflow", comments: "Workflow", workflows: "Workflow",
      marketing: "Marketing",
      work: "Work",
      graph: "Layers", capture: "Layers", analysis: "Layers", decision: "Layers",
      files: "Files"
    };
    var SCOPE_GROUP_ORDER = ["CRM", "Signals", "Workflow", "Marketing", "Work", "Files", "Layers", "Other"];
    var DEFAULT_ON = ["contacts:read","accounts:read","activities:read","mentions:read","rag:read"];
    async function fetchScopeGroups() {
      var r = await fetch(location.origin + "/rest/v1/rpc/pat_allowed_scopes_list", {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": window.CB_SUPABASE_ANON, "Authorization": "Bearer " + tok() },
        body: "{}"
      });
      if (!r.ok) throw new Error("failed to load scopes (" + r.status + ")");
      var scopes = await r.json();
      var byLabel = {};
      (scopes || []).forEach(function(s) {
        var label = SCOPE_GROUP_OF[s.split(":")[0]] || "Other";
        (byLabel[label] = byLabel[label] || []).push(s);
      });
      return SCOPE_GROUP_ORDER.filter(function(l) { return byLabel[l]; })
        .map(function(l) { return { label: l, scopes: byLabel[l] }; });
    }
    async function buildGrid() {
      var groups = await fetchScopeGroups();
      var grid = document.getElementById("scopeGrid");
      grid.innerHTML = "";
      groups.forEach(function(g) {
        var hdr = document.createElement("div");
        hdr.className = "col-span-2 sm:col-span-3 text-xs font-medium text-gray-500 uppercase tracking-wider mt-2 first:mt-0";
        hdr.textContent = g.label;
        grid.appendChild(hdr);
        g.scopes.forEach(function(s) {
          var label = document.createElement("label");
          label.className = "flex items-center gap-1.5 text-sm text-gray-300 cursor-pointer select-none";
          var cb = document.createElement("input");
          cb.type = "checkbox"; cb.value = s;
          cb.className = "accent-indigo-500 w-3.5 h-3.5 rounded scope-cb";
          if (DEFAULT_ON.indexOf(s) !== -1) cb.checked = true;
          var txt = document.createElement("span");
          txt.className = "text-xs"; txt.textContent = s;
          label.appendChild(cb); label.appendChild(txt);
          grid.appendChild(label);
        });
      });
    }
    function getSelectedScopes() {
      var cbs = document.querySelectorAll(".scope-cb");
      var out = [];
      cbs.forEach(function(cb) { if (cb.checked) out.push(cb.value); });
      return out;
    }
    document.getElementById("toggleAll").onclick = function() {
      var cbs = document.querySelectorAll(".scope-cb");
      var allChecked = true;
      cbs.forEach(function(cb) { if (!cb.checked) allChecked = false; });
      cbs.forEach(function(cb) { cb.checked = !allChecked; });
      this.textContent = allChecked ? "Select all" : "Deselect all";
    };
    document.getElementById("reload").onclick = () => load().catch(function(e) { alert(e.message); });
    document.getElementById("issue").onclick = async function() {
      document.getElementById("once").style.display = "none";
      var nm = (document.getElementById("name").value || "").trim();
      if (!nm) return alert("Enter a name for this token.");
      const scopes = getSelectedScopes();
      const r = await fetch(location.origin + "/functions/v1/auth-pat", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok(), "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "issue",
          name: nm,
          scopes,
          ttl_preset: document.getElementById("ttl").value,
        }),
      });
      const j = await r.json();
      if (!r.ok) return alert(j.error || "issue failed");
      const row = j.token || {};
      const plain = row.token_plaintext || row.out_token_plaintext || JSON.stringify(row);
      const el = document.getElementById("once");
      el.style.display = "block";
      el.textContent = "Copy now — shown once:\\n" + plain;
      await load();
    };
    init().catch(function(e) {
      document.getElementById("gate").textContent = e.message || String(e);
    });
  </script>
</body>
</html>`;

export const HTML_ACCOUNT = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Account · Chytr</title>
  ${TAILWIND_SESSION}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${HEADER_ACCOUNT_APP}
  <div class="max-w-3xl mx-auto px-4 py-6">
    <div id="gate" class="text-red-400 text-sm mb-4"></div>

    <section id="main" style="display:none">
      <!-- Tabs -->
      <div class="flex border-b border-gray-800 mb-6">
        <button data-tab="keys" class="tab-btn px-4 py-2.5 text-sm font-medium border-b-2 transition-colors">API Keys</button>
        <button data-tab="integrations" class="tab-btn px-4 py-2.5 text-sm font-medium border-b-2 transition-colors">Integrations</button>
        <button data-tab="agents" class="tab-btn px-4 py-2.5 text-sm font-medium border-b-2 transition-colors">Agents</button>
      </div>

      <!-- ============ API Keys tab ============ -->
      <div id="tab-keys" class="tab-panel">
        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <h2 class="text-lg font-semibold text-white mb-4">Issue new token</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs text-gray-400 mb-1">Name</label>
              <input id="patName" type="text" placeholder="e.g. Cursor CLI, automation bot"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label class="block text-xs text-gray-400 mb-1">TTL</label>
              <select id="patTtl"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option>1h</option><option>24h</option><option selected>7d</option><option>30d</option><option>forever</option>
              </select>
            </div>
          </div>
          <div class="mt-4">
            <div class="flex items-center justify-between mb-2">
              <label class="block text-xs text-gray-400">Scopes</label>
              <button type="button" id="patToggleAll" class="text-xs text-indigo-400 hover:text-indigo-300 transition-colors">Select all</button>
            </div>
            <div id="patScopeGrid" class="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5">
            </div>
          </div>
          <button id="patIssue"
            class="mt-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
            Create token
          </button>
          <pre id="patOnce" style="display:none"
            class="mt-4 bg-gray-800 border border-gray-700 text-emerald-400 text-xs rounded-lg px-4 py-3 overflow-auto whitespace-pre-wrap break-all"></pre>
        </div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold text-white">Active tokens</h2>
            <button id="patReload" class="text-indigo-400 hover:text-indigo-300 text-sm transition-colors">Refresh</button>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-400 border-b border-gray-800">
                  <th class="pb-2 font-medium">Prefix</th>
                  <th class="pb-2 font-medium">Name</th>
                  <th class="pb-2 font-medium">Scopes</th>
                  <th class="pb-2 font-medium">Expires</th>
                  <th class="pb-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody id="patRows" class="divide-y divide-gray-800"></tbody>
            </table>
          </div>
        </div>

        <div id="patRevokedSection" style="display:none" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl opacity-60">
          <h2 class="text-base font-semibold text-gray-400 mb-4">Revoked tokens</h2>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-500 border-b border-gray-800">
                  <th class="pb-2 font-medium">Prefix</th>
                  <th class="pb-2 font-medium">Name</th>
                  <th class="pb-2 font-medium">Scopes</th>
                  <th class="pb-2 font-medium">Revoked</th>
                </tr>
              </thead>
              <tbody id="patRevokedRows" class="divide-y divide-gray-800"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- ============ Agents tab ============ -->
      <div id="tab-agents" class="tab-panel" style="display:none">
        <div id="agtFlash" style="display:none" class="mb-4 text-sm rounded-lg px-4 py-2.5 border"></div>
        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <h2 class="text-lg font-semibold text-white mb-1">Agent runtimes</h2>
          <p class="text-gray-400 text-sm mb-4">URL + token for Cursor Automations, Grok Bots (same webhook host), or Claude CCR. Token stored in Vault — never shown again. Bind jobs to a runtime in Cockpit → Queue.</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs text-gray-400 mb-1">Name</label>
              <input id="agtName" type="text" placeholder="e.g. cursor-marketing, claude-wiki"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label class="block text-xs text-gray-400 mb-1">Runtime</label>
              <select id="agtRuntime"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option value="cursor_automation">Cursor Automation (webhook)</option>
                <option value="claude_ccr">Claude CCR</option>
                <option value="claude_ccma">Claude CCMA (later)</option>
                <option value="grok_bot">Grok Bots (webhook)</option>
              </select>
            </div>
            <div class="sm:col-span-2">
              <label class="block text-xs text-gray-400 mb-1">Endpoint URL</label>
              <input id="agtUrl" type="url" placeholder="https://…"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div class="sm:col-span-2">
              <label class="block text-xs text-gray-400 mb-1">Bearer token</label>
              <input id="agtToken" type="password" autocomplete="off" placeholder="Paste once — stored in Vault"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <button id="agtSave" type="button"
            class="mt-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
            Save runtime
          </button>
        </div>
        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold text-white">Saved runtimes</h2>
            <button id="agtReload" type="button" class="text-indigo-400 hover:text-indigo-300 text-sm transition-colors">Refresh</button>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-400 border-b border-gray-800">
                  <th class="pb-2 font-medium">Name</th>
                  <th class="pb-2 font-medium">Runtime</th>
                  <th class="pb-2 font-medium">URL</th>
                  <th class="pb-2 font-medium">Token</th>
                  <th class="pb-2 font-medium">Status</th>
                  <th class="pb-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody id="agtRows" class="divide-y divide-gray-800"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- ============ Integrations tab ============ -->
      <div id="tab-integrations" class="tab-panel" style="display:none">
        <div id="intFlash" style="display:none" class="mb-4 text-sm rounded-lg px-4 py-2.5 border"></div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <div class="flex items-center gap-3 mb-1">
            <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
            <h2 class="text-lg font-semibold text-white">Google</h2>
          </div>
          <p class="text-gray-400 text-sm mb-4">Gmail · Calendar · Drive (read-only). Tokens stored in Vault.</p>
          <div class="flex gap-3 items-end">
            <div class="flex-1">
              <label class="block text-xs text-gray-400 mb-1">Label (optional)</label>
              <input id="intLabel" placeholder="e.g. Work"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <button type="button" id="intConnect"
              class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors whitespace-nowrap">
              Connect Google
            </button>
          </div>
        </div>

        <div id="xAppCredCard" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6" style="display:none">
          <div class="flex items-center gap-3 mb-1">
            <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
            <h2 class="text-lg font-semibold text-white">X App Credentials</h2>
            <span id="xAppStatus" class="text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400">Not configured</span>
          </div>
          <p class="text-gray-400 text-sm mb-4">Paste your X Developer Portal OAuth 2.0 Client ID and Client Secret. Stored encrypted in Vault &mdash; never in code or env.</p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div>
              <label class="block text-xs text-gray-400 mb-1">Client ID</label>
              <input id="xAppCid" placeholder="X OAuth 2.0 Client ID"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label class="block text-xs text-gray-400 mb-1">Client Secret</label>
              <input id="xAppCsec" type="password" placeholder="X OAuth 2.0 Client Secret"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <button type="button" id="xAppSave"
            class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
            Save to Vault
          </button>
        </div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <div class="flex items-center gap-3 mb-1">
            <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
            <h2 class="text-lg font-semibold text-white">X (Twitter)</h2>
          </div>
          <p class="text-gray-400 text-sm mb-4">Connect handles for the marketing engine to publish memes, demos, threads, and reposts. Tokens stored in Vault.</p>
          <div class="flex gap-3 items-end">
            <div class="flex-1">
              <label class="block text-xs text-gray-400 mb-1">Label (e.g. chytr or personal)</label>
              <input id="xLabel" placeholder="chytr"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <button type="button" id="xConnect"
              class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors whitespace-nowrap">
              Connect X
            </button>
          </div>
          <p id="xConnectHint" class="text-xs text-gray-500 mt-2" style="display:none">Save X App Credentials above before connecting handles.</p>
        </div>

        <div id="igAppCredCard" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6" style="display:none">
          <div class="flex items-center gap-3 mb-1">
            <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>
            <h2 class="text-lg font-semibold text-white">Instagram App Credentials</h2>
            <span id="igAppStatus" class="text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400">Not configured</span>
          </div>
          <p class="text-gray-400 text-sm mb-4">Meta Developer App ID and Secret (Facebook Login for Business). Stored encrypted in Vault.</p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div>
              <label class="block text-xs text-gray-400 mb-1">App ID</label>
              <input id="igAppCid" placeholder="Meta App ID"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label class="block text-xs text-gray-400 mb-1">App Secret</label>
              <input id="igAppCsec" type="password" placeholder="Meta App Secret"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <button type="button" id="igAppSave"
            class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
            Save to Vault
          </button>
        </div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <div class="flex items-center gap-3 mb-1">
            <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>
            <h2 class="text-lg font-semibold text-white">Instagram</h2>
          </div>
          <p class="text-gray-400 text-sm mb-4">Connect Instagram Business accounts for scheduled publishing. Requires a linked Facebook Page.</p>
          <div class="flex gap-3 items-end">
            <div class="flex-1">
              <label class="block text-xs text-gray-400 mb-1">Label (e.g. chytr)</label>
              <input id="igLabel" placeholder="chytr"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <button type="button" id="igConnect"
              class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors whitespace-nowrap">
              Connect Instagram
            </button>
          </div>
          <p id="igConnectHint" class="text-xs text-gray-500 mt-2" style="display:none">Save Instagram App Credentials above before connecting accounts.</p>
        </div>

        <div id="tiktokAppCredCard" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6" style="display:none">
          <div class="flex items-center gap-3 mb-1">
            <h2 class="text-lg font-semibold text-white">TikTok App Credentials</h2>
            <span id="tiktokAppStatus" class="text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400">Not configured</span>
          </div>
          <p class="text-gray-400 text-sm mb-4">TikTok for Developers Client Key and Secret (Login Kit). Stored encrypted in Vault.</p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div>
              <label class="block text-xs text-gray-400 mb-1">Client Key</label>
              <input id="tiktokAppKey" placeholder="TikTok Client Key"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <div>
              <label class="block text-xs text-gray-400 mb-1">Client Secret</label>
              <input id="tiktokAppSec" type="password" placeholder="TikTok Client Secret"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <button type="button" id="tiktokAppSave"
            class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors">
            Save to Vault
          </button>
        </div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
          <h2 class="text-lg font-semibold text-white mb-1">TikTok</h2>
          <p class="text-gray-400 text-sm mb-4">Connect for draft video uploads to the creator inbox (video.upload scope).</p>
          <div class="flex gap-3 items-end">
            <div class="flex-1">
              <label class="block text-xs text-gray-400 mb-1">Label (optional)</label>
              <input id="tiktokLabel" placeholder="chytr"
                class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
            <button type="button" id="tiktokConnect"
              class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors whitespace-nowrap">
              Connect TikTok
            </button>
          </div>
          <p id="tiktokConnectHint" class="text-xs text-gray-500 mt-2" style="display:none">Save TikTok App Credentials above before connecting.</p>
        </div>

        <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl">
          <h3 class="text-base font-semibold text-white mb-4">Connected accounts</h3>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-left text-gray-400 border-b border-gray-800">
                  <th class="pb-2 font-medium">Provider</th>
                  <th class="pb-2 font-medium">Account</th>
                  <th class="pb-2 font-medium">Label</th>
                  <th class="pb-2 font-medium">Connected</th>
                  <th class="pb-2"></th>
                </tr>
              </thead>
              <tbody id="intRows" class="divide-y divide-gray-800"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  </div>

  <div id="patEditModal" class="hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
    <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-xl">
      <h3 class="text-white font-semibold mb-1">Edit scopes</h3>
      <p class="text-gray-500 text-xs mb-4">Prefix <span id="patEditPrefixLbl" class="text-gray-300 font-mono"></span></p>
      <input type="hidden" id="patEditId" value="" />
      <div id="patEditScopeGrid" class="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 max-h-72 overflow-y-auto border border-gray-800 rounded-lg p-3 mb-4"></div>
      <div class="flex gap-2 justify-end">
        <button type="button" id="patEditCancel" class="bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-medium rounded-lg px-4 py-2 text-sm">Cancel</button>
        <button type="button" id="patEditSave" class="bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg px-4 py-2 text-sm">Save scopes</button>
      </div>
    </div>
  </div>

  <style>
    .tab-btn { color: rgb(var(--cb-muted)); border-color: transparent; }
    .tab-btn.active { color: rgb(var(--cb-ink)); border-color: rgb(var(--cb-accent)); }
    .tab-btn:hover:not(.active) { color: rgb(var(--cb-ink)); }
  </style>

  <script>
    window.CB_SUPABASE_ANON = window.CB_SUPABASE_ANON || "";
    var tok = function () { return sessionStorage.getItem("access_token"); };
    function authUiUrl(page) { return location.origin + "/functions/v1/auth-pages?page=" + encodeURIComponent(page); }
    function restHeaders() {
      return { "Content-Type": "application/json", "Accept": "application/json",
        "apikey": window.CB_SUPABASE_ANON, "Authorization": "Bearer " + tok() };
    }

    /* ---- Tabs ---- */
    var tabs = document.querySelectorAll(".tab-btn");
    function switchTab(key) {
      tabs.forEach(function(b) { b.classList.toggle("active", b.getAttribute("data-tab") === key); });
      document.querySelectorAll(".tab-panel").forEach(function(p) { p.style.display = "none"; });
      if (key === "agents") {
        loadAgents().catch(function(e) { agtFlash(String(e.message || e), false); });
      }
      var el = document.getElementById("tab-" + key);
      if (el) el.style.display = "block";
    }
    tabs.forEach(function(b) { b.onclick = function() { switchTab(b.getAttribute("data-tab")); }; });

    /* pick initial tab from hash or query */
    var qs = new URLSearchParams(location.search);
    var initTab = qs.get("tab") || (location.hash ? location.hash.slice(1) : "") || "keys";
    if (initTab !== "keys" && initTab !== "integrations" && initTab !== "agents") initTab = "keys";
    switchTab(initTab);

    /* ---- Integration flash messages ---- */
    var intFlash = document.getElementById("intFlash");
    if (qs.get("ok") === "1") {
      intFlash.style.display = "block";
      intFlash.className = "mb-4 text-sm rounded-lg px-4 py-2.5 border bg-emerald-900/30 border-emerald-800 text-emerald-400";
      var okProv = qs.get("provider");
      var okLabel = okProv === "x" ? "X" : okProv === "instagram" ? "Instagram" : okProv === "tiktok" ? "TikTok" : "Google";
      intFlash.textContent = okLabel + " account connected successfully.";
      switchTab("integrations");
    } else if (qs.get("err")) {
      intFlash.style.display = "block";
      intFlash.className = "mb-4 text-sm rounded-lg px-4 py-2.5 border bg-red-900/30 border-red-800 text-red-400";
      intFlash.textContent = "Error: " + (qs.get("err") || "unknown");
      switchTab("integrations");
    }

    /* ---- Init ---- */
    async function init() {
      if (!tok()) {
        document.getElementById("gate").innerHTML = 'No session — <a href="' + authUiUrl("signin") + '" class="underline text-indigo-400">Sign in</a>.';
        return;
      }
      document.getElementById("main").style.display = "block";

      /* Header user email */
      try {
        var uRes = await fetch(location.origin + "/auth/v1/user", {
          headers: { "apikey": window.CB_SUPABASE_ANON, "Authorization": "Bearer " + tok() }
        });
        if (uRes.ok) {
          var u = await uRes.json();
          var email = (u.user && u.user.email) || u.email || "";
          var hel = document.getElementById("hdrEmail");
          if (hel && email) hel.textContent = email;
        }
      } catch (_) { /* header degrades */ }

      await Promise.all([
        loadTokens(),
        loadIntegrations(),
        loadAgents().catch(function(e) { console.warn("agents load", e); })
      ]);
    }

    document.getElementById("hdrSignOut").onclick = function() {
      sessionStorage.removeItem("access_token");
      sessionStorage.removeItem("refresh_token");
      location.href = authUiUrl("signin");
    };
    document.getElementById("crumbHome").onclick = function() {
      location.href = location.origin + "/functions/v1/home-pages?page=home";
    };
    document.getElementById("crumbCockpit").onclick = function() {
      location.href = location.origin + "/functions/v1/cockpit-pages?page=home";
    };
    document.getElementById("crumbVoice").onclick = function() {
      location.href = location.origin + "/functions/v1/voice-pages?page=voice";
    };

    /* ============ API Keys logic ============ */
    // Scope checkboxes render from public.pat_allowed_scopes_list() — the DB
    // validator (_pat_allowed_scopes) is the single source of truth, so this
    // UI can never drift from it. Grouping is display-only, keyed on the
    // scope's first segment; unknown families land under "Other".
    var SCOPE_GROUP_OF = {
      contacts: "CRM", accounts: "CRM", deals: "CRM", projects: "CRM", products: "CRM",
      activities: "Signals", mentions: "Signals", rag: "Signals", voice: "Signals", skills: "Signals",
      campaigns: "Workflow", approvals: "Workflow", cockpit: "Workflow",
      tasks: "Workflow", comments: "Workflow", workflows: "Workflow",
      marketing: "Marketing",
      work: "Work",
      graph: "Layers", capture: "Layers", analysis: "Layers", decision: "Layers",
      files: "Files"
    };
    var SCOPE_GROUP_ORDER = ["CRM", "Signals", "Workflow", "Marketing", "Work", "Files", "Layers", "Other"];
    var SCOPE_GROUPS = []; // populated from the DB at load; the edit modal reuses it
    var DEFAULT_ON = ["contacts:read","accounts:read","activities:read","mentions:read","rag:read"];
    async function fetchScopeGroups() {
      var r = await fetch(location.origin + "/rest/v1/rpc/pat_allowed_scopes_list", {
        method: "POST", headers: restHeaders(), body: "{}"
      });
      if (!r.ok) throw new Error("failed to load scopes (" + r.status + ")");
      var scopes = await r.json();
      var byLabel = {};
      (scopes || []).forEach(function(s) {
        var label = SCOPE_GROUP_OF[s.split(":")[0]] || "Other";
        (byLabel[label] = byLabel[label] || []).push(s);
      });
      return SCOPE_GROUP_ORDER.filter(function(l) { return byLabel[l]; })
        .map(function(l) { return { label: l, scopes: byLabel[l] }; });
    }
    async function buildScopeGrid() {
      SCOPE_GROUPS = await fetchScopeGroups();
      var grid = document.getElementById("patScopeGrid");
      grid.innerHTML = "";
      SCOPE_GROUPS.forEach(function(g) {
        var hdr = document.createElement("div");
        hdr.className = "col-span-2 sm:col-span-3 text-xs font-medium text-gray-500 uppercase tracking-wider mt-2 first:mt-0";
        hdr.textContent = g.label;
        grid.appendChild(hdr);
        g.scopes.forEach(function(s) {
          var id = "sc_" + s.replace(":", "_");
          var label = document.createElement("label");
          label.className = "flex items-center gap-1.5 text-sm text-gray-300 cursor-pointer select-none";
          var cb = document.createElement("input");
          cb.type = "checkbox"; cb.value = s; cb.id = id;
          cb.className = "accent-indigo-500 w-3.5 h-3.5 rounded scope-cb";
          if (DEFAULT_ON.indexOf(s) !== -1) cb.checked = true;
          var txt = document.createElement("span");
          txt.className = "text-xs"; txt.textContent = s;
          label.appendChild(cb);
          label.appendChild(txt);
          grid.appendChild(label);
        });
      });
    }
    buildScopeGrid().catch(function(e) {
      document.getElementById("patScopeGrid").textContent = e.message || "failed to load scopes";
    });
    function getSelectedScopes() {
      var cbs = document.querySelectorAll("#patScopeGrid .scope-cb");
      var out = [];
      cbs.forEach(function(cb) { if (cb.checked) out.push(cb.value); });
      return out;
    }
    document.getElementById("patToggleAll").onclick = function() {
      var cbs = document.querySelectorAll("#patScopeGrid .scope-cb");
      var allChecked = true;
      cbs.forEach(function(cb) { if (!cb.checked) allChecked = false; });
      cbs.forEach(function(cb) { cb.checked = !allChecked; });
      this.textContent = allChecked ? "Select all" : "Deselect all";
    };

    var _lastActiveTokens = [];
    function fillPatEditScopeGrid(selectedList) {
      var sel = {};
      (selectedList || []).forEach(function(s) { sel[s] = true; });
      var grid = document.getElementById("patEditScopeGrid");
      grid.innerHTML = "";
      SCOPE_GROUPS.forEach(function(g) {
        var hdr = document.createElement("div");
        hdr.className = "col-span-2 sm:col-span-3 text-xs font-medium text-gray-500 uppercase tracking-wider mt-2 first:mt-0";
        hdr.textContent = g.label;
        grid.appendChild(hdr);
        g.scopes.forEach(function(s) {
          var id = "ed_sc_" + s.replace(/:/g, "_");
          var label = document.createElement("label");
          label.className = "flex items-center gap-1.5 text-sm text-gray-300 cursor-pointer select-none";
          var cb = document.createElement("input");
          cb.type = "checkbox";
          cb.value = s;
          cb.id = id;
          cb.className = "accent-indigo-500 w-3.5 h-3.5 rounded scope-cb-edit";
          cb.checked = !!sel[s];
          var txt = document.createElement("span");
          txt.className = "text-xs";
          txt.textContent = s;
          label.appendChild(cb);
          label.appendChild(txt);
          grid.appendChild(label);
        });
      });
    }
    function openPatEditModal(t) {
      document.getElementById("patEditId").value = t.id;
      document.getElementById("patEditPrefixLbl").textContent = t.token_prefix || "";
      fillPatEditScopeGrid(t.scopes || []);
      document.getElementById("patEditModal").classList.remove("hidden");
    }
    function closePatEditModal() {
      document.getElementById("patEditModal").classList.add("hidden");
    }
    document.getElementById("patEditCancel").onclick = closePatEditModal;
    document.getElementById("patEditModal").onclick = function(ev) {
      if (ev.target === document.getElementById("patEditModal")) closePatEditModal();
    };
    document.getElementById("patEditSave").onclick = async function() {
      var id = document.getElementById("patEditId").value;
      var scopes = [];
      document.querySelectorAll("#patEditScopeGrid .scope-cb-edit").forEach(function(cb) {
        if (cb.checked) scopes.push(cb.value);
      });
      var r = await fetch(location.origin + "/functions/v1/auth-pat", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok(), "Content-Type": "application/json" },
        body: JSON.stringify({ op: "update_scopes", id: id, scopes: scopes }),
      });
      var j = await r.json();
      if (!r.ok) return alert(j.error || "update failed");
      closePatEditModal();
      await loadTokens();
    };

    async function loadTokens() {
      var r = await fetch(location.origin + "/functions/v1/auth-pat", {
        headers: { Authorization: "Bearer " + tok() },
      });
      var j = await r.json();
      if (!r.ok) throw new Error(j.error || "list failed");
      var all = j.tokens || [];
      var active = all.filter(function(t) { return !t.revoked_at; });
      var revoked = all.filter(function(t) { return !!t.revoked_at; });
      _lastActiveTokens = active;

      var tb = document.getElementById("patRows");
      tb.innerHTML = "";
      for (var i = 0; i < active.length; i++) {
        var t = active[i];
        var tr = document.createElement("tr");
        tr.className = "text-gray-300";
        var cells = [
          t.token_prefix || "",
          t.name || "—",
          (t.scopes || []).join(", "),
          t.expires_at ? new Date(t.expires_at).toLocaleDateString() : "never"
        ];
        cells.forEach(function(txt) {
          var td = document.createElement("td");
          td.className = "py-2.5 pr-4";
          td.textContent = txt;
          tr.appendChild(td);
        });
        var tdAct = document.createElement("td");
        tdAct.className = "py-2.5 text-right whitespace-nowrap";
        var btnEd = document.createElement("button");
        btnEd.setAttribute("data-id", t.id);
        btnEd.textContent = "Edit scopes";
        btnEd.className = "text-indigo-400 hover:text-indigo-300 text-xs transition-colors mr-3";
        tdAct.appendChild(btnEd);
        var btn = document.createElement("button");
        btn.setAttribute("data-id", t.id);
        btn.textContent = "Revoke";
        btn.className = "text-red-400 hover:text-red-300 text-xs transition-colors";
        tdAct.appendChild(btn);
        tr.appendChild(tdAct);
        tb.appendChild(tr);
      }
      if (active.length === 0) {
        var etr = document.createElement("tr");
        var etd = document.createElement("td");
        etd.colSpan = 5;
        etd.className = "py-4 text-gray-500 text-sm text-center";
        etd.textContent = "No active tokens.";
        etr.appendChild(etd);
        tb.appendChild(etr);
      }
      tb.querySelectorAll("button[data-id]").forEach(function(b) {
        if (b.textContent === "Revoke") {
          b.onclick = async function() {
            await fetch(location.origin + "/functions/v1/auth-pat", {
              method: "POST",
              headers: { Authorization: "Bearer " + tok(), "Content-Type": "application/json" },
              body: JSON.stringify({ op: "revoke", id: b.getAttribute("data-id") }),
            });
            await loadTokens();
          };
        } else {
          b.onclick = function() {
            var id = b.getAttribute("data-id");
            var tokRow = _lastActiveTokens.filter(function(x) { return x.id === id; })[0];
            if (tokRow) openPatEditModal(tokRow);
          };
        }
      });

      var rSec = document.getElementById("patRevokedSection");
      var rTb = document.getElementById("patRevokedRows");
      rTb.innerHTML = "";
      if (revoked.length > 0) {
        rSec.style.display = "block";
        for (var k = 0; k < revoked.length; k++) {
          var rv = revoked[k];
          var rtr = document.createElement("tr");
          rtr.className = "text-gray-500";
          var rcells = [rv.token_prefix || "", rv.name || "—", (rv.scopes || []).join(", "), rv.revoked_at ? new Date(rv.revoked_at).toLocaleDateString() : ""];
          rcells.forEach(function(txt) {
            var rtd = document.createElement("td");
            rtd.className = "py-2 pr-4";
            rtd.textContent = txt;
            rtr.appendChild(rtd);
          });
          rTb.appendChild(rtr);
        }
      } else {
        rSec.style.display = "none";
      }
    }
    document.getElementById("patReload").onclick = function() { loadTokens().catch(function(e) { alert(e.message); }); };
    document.getElementById("patIssue").onclick = async function() {
      document.getElementById("patOnce").style.display = "none";
      var nm = (document.getElementById("patName").value || "").trim();
      if (!nm) return alert("Enter a name for this token.");
      var scopes = getSelectedScopes();
      var r = await fetch(location.origin + "/functions/v1/auth-pat", {
        method: "POST",
        headers: { Authorization: "Bearer " + tok(), "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "issue",
          name: nm,
          scopes: scopes,
          ttl_preset: document.getElementById("patTtl").value,
        }),
      });
      var j = await r.json();
      if (!r.ok) return alert(j.error || "issue failed");
      var row = j.token || {};
      var plain = row.token_plaintext || row.out_token_plaintext || JSON.stringify(row);
      var el = document.getElementById("patOnce");
      el.style.display = "block";
      el.textContent = "Copy now — shown once:\\n" + plain;
      await loadTokens();
    };

    /* ============ Agents logic ============ */
    function agtFlash(msg, ok) {
      var el = document.getElementById("agtFlash");
      el.style.display = "block";
      el.className = "mb-4 text-sm rounded-lg px-4 py-2.5 border " + (ok
        ? "bg-emerald-900/30 border-emerald-800 text-emerald-400"
        : "bg-red-900/30 border-red-800 text-red-400");
      el.textContent = msg;
    }
    async function loadAgents() {
      var r = await fetch(location.origin + "/rest/v1/rpc/ops_agent_runtime_list", {
        method: "POST", headers: restHeaders(), body: "{}"
      });
      var data = await r.json();
      if (!r.ok) throw new Error((data && data.message) || (data && data.error) || "list failed");
      var rows = Array.isArray(data) ? data : [];
      var tb = document.getElementById("agtRows");
      tb.innerHTML = "";
      if (!rows.length) {
        var etr = document.createElement("tr");
        var etd = document.createElement("td");
        etd.colSpan = 6;
        etd.className = "py-4 text-gray-500 text-sm text-center";
        etd.textContent = "No agent runtimes yet — add Cursor webhook + Claude CCR above.";
        etr.appendChild(etd);
        tb.appendChild(etr);
        return;
      }
      for (var i = 0; i < rows.length; i++) {
        var a = rows[i];
        var tr = document.createElement("tr");
        tr.className = "text-gray-300";
        var urlShort = (a.endpoint_url || "").length > 48 ? (a.endpoint_url.slice(0, 45) + "…") : (a.endpoint_url || "—");
        var cells = [
          a.name || "—",
          a.runtime || "—",
          urlShort,
          a.has_token ? "Vault ✓" : "missing",
          a.enabled === false ? "disabled" : "enabled"
        ];
        cells.forEach(function(txt) {
          var td = document.createElement("td");
          td.className = "py-2.5 pr-4";
          td.textContent = txt;
          if (txt === "missing") td.className += " text-amber-400";
          tr.appendChild(td);
        });
        var t3 = document.createElement("td");
        t3.className = "py-2.5 text-right";
        if (a.enabled !== false) {
          var b = document.createElement("button");
          b.textContent = "Disable";
          b.className = "text-red-400 hover:text-red-300 text-xs transition-colors";
          b.setAttribute("data-id", a.id);
          t3.appendChild(b);
        }
        tr.appendChild(t3);
        tb.appendChild(tr);
      }
      tb.querySelectorAll("button[data-id]").forEach(function(btn) {
        btn.onclick = (function(id) {
          return async function() {
            btn.disabled = true;
            try {
              var r2 = await fetch(location.origin + "/rest/v1/rpc/ops_agent_runtime_disable", {
                method: "POST", headers: restHeaders(),
                body: JSON.stringify({ p_id: id })
              });
              var j2 = await r2.json().catch(function() { return {}; });
              if (!r2.ok) throw new Error((j2 && j2.message) || "disable failed");
              agtFlash("Runtime disabled.", true);
              await loadAgents();
            } catch (e) {
              agtFlash(String(e.message || e), false);
              btn.disabled = false;
            }
          };
        })(btn.getAttribute("data-id"));
      });
    }
    document.getElementById("agtReload").onclick = function() {
      loadAgents().catch(function(e) { agtFlash(String(e.message || e), false); });
    };
    document.getElementById("agtSave").onclick = async function() {
      var btn = document.getElementById("agtSave");
      btn.disabled = true;
      try {
        var name = String(document.getElementById("agtName").value || "").trim();
        var runtime = String(document.getElementById("agtRuntime").value || "").trim();
        var url = String(document.getElementById("agtUrl").value || "").trim();
        var token = String(document.getElementById("agtToken").value || "");
        if (!name || !runtime || !url) throw new Error("name, runtime, and URL required");
        if (!token.trim()) throw new Error("token required on create/update");
        var r = await fetch(location.origin + "/rest/v1/rpc/ops_agent_runtime_upsert", {
          method: "POST", headers: restHeaders(),
          body: JSON.stringify({
            p_name: name,
            p_runtime: runtime,
            p_endpoint_url: url,
            p_token: token,
            p_enabled: true
          })
        });
        var j = await r.json().catch(function() { return {}; });
        if (!r.ok) throw new Error((j && j.message) || (j && j.error) || "save failed");
        document.getElementById("agtToken").value = "";
        // Single-quoted: this HTML lives in a TS template literal — \" collapses to " and breaks JS.
        agtFlash('Saved runtime "' + name + '" (token in Vault).', true);
        await loadAgents();
      } catch (e) {
        agtFlash(String(e.message || e), false);
      } finally {
        btn.disabled = false;
      }
    };

    /* ============ Integrations logic ============ */
    async function loadIntegrations() {
      var u = new URL(location.origin + "/rest/v1/user_provider_connections");
      u.searchParams.set("select", "id,provider,label,account_email,created_at");
      u.searchParams.set("provider", "in.(google,x,instagram,tiktok)");
      u.searchParams.set("order", "created_at.desc");
      u.searchParams.set("revoked_at", "is.null");
      var r = await fetch(u.toString(), { headers: restHeaders() });
      var data = await r.json();
      if (!r.ok) throw new Error((data && data.message) || "list failed");
      var tb = document.getElementById("intRows");
      tb.innerHTML = "";
      if (!data || data.length === 0) {
        var etr = document.createElement("tr");
        var etd = document.createElement("td");
        etd.colSpan = 5;
        etd.className = "py-4 text-gray-500 text-sm text-center";
        etd.textContent = "No accounts connected yet.";
        etr.appendChild(etd);
        tb.appendChild(etr);
        return;
      }
      for (var i = 0; i < data.length; i++) {
        var c = data[i];
        var tr = document.createElement("tr");
        tr.className = "text-gray-300";
        var providerLabel = c.provider === "x" ? "X" : c.provider === "instagram" ? "Instagram" : c.provider === "tiktok" ? "TikTok" : "Google";
        var account = (c.provider === "x" || c.provider === "instagram") ? ("@" + (c.account_email || "")) : (c.account_email || "\\u2014");
        var cells = [providerLabel, account, c.label || "\\u2014", c.created_at ? new Date(c.created_at).toLocaleDateString() : ""];
        cells.forEach(function(txt) {
          var td = document.createElement("td");
          td.className = "py-2.5 pr-4";
          td.textContent = txt;
          tr.appendChild(td);
        });
        var t3 = document.createElement("td");
        t3.className = "py-2.5 text-right";
        var b = document.createElement("button");
        b.textContent = "Disconnect";
        b.className = "text-red-400 hover:text-red-300 text-xs transition-colors";
        b.setAttribute("data-id", c.id);
        t3.appendChild(b);
        tr.appendChild(t3);
        tb.appendChild(tr);
      }
      tb.querySelectorAll("button[data-id]").forEach(function(btn) {
        btn.onclick = (function(id) {
          return async function() {
            btn.disabled = true;
            btn.textContent = "Disconnecting...";
            var r2 = await fetch(location.origin + "/functions/v1/oauth-integrations", {
              method: "POST",
              headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
              body: JSON.stringify({ op: "revoke", connection_id: id })
            });
            var j2 = await r2.json();
            if (!r2.ok) { alert(j2.error || "revoke failed"); btn.disabled = false; btn.textContent = "Disconnect"; return; }
            await loadIntegrations();
          };
        })(btn.getAttribute("data-id"));
      });
    }
    document.getElementById("intConnect").onclick = async function() {
      var btn = document.getElementById("intConnect");
      btn.disabled = true;
      btn.textContent = "Redirecting...";
      try {
        var lab = document.getElementById("intLabel").value;
        var body = { provider: "google" };
        if (lab && String(lab).trim()) body.label = String(lab).trim();
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify(body)
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "start failed");
        if (j.authorize_url) location.href = j.authorize_url;
      } catch(e) {
        document.getElementById("gate").textContent = e.message || "Error";
        btn.disabled = false;
        btn.textContent = "Connect Google";
      }
    };

    /* ============ X provider logic ============ */
    async function refreshXAppStatus() {
      var statusEl = document.getElementById("xAppStatus");
      var hint = document.getElementById("xConnectHint");
      var connectBtn = document.getElementById("xConnect");
      var configured = false;
      try {
        var r = await fetch(location.origin + "/rest/v1/rpc/integration_provider_app_configured", {
          method: "POST",
          headers: restHeaders(),
          body: JSON.stringify({ p_provider: "x" })
        });
        if (r.ok) { var j = await r.json(); configured = !!j; }
      } catch (_) {}
      if (configured) {
        statusEl.textContent = "Configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-emerald-900/40 text-emerald-300";
        connectBtn.disabled = false;
        hint.style.display = "none";
      } else {
        statusEl.textContent = "Not configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400";
        connectBtn.disabled = true;
        hint.style.display = "block";
      }
    }
    async function showXAppCardIfOwner() {
      var card = document.getElementById("xAppCredCard");
      try {
        var r = await fetch(location.origin + "/rest/v1/provider_app_secrets?select=provider&limit=1", {
          headers: restHeaders()
        });
        if (r.ok) card.style.display = "block";
      } catch (_) {}
    }
    document.getElementById("xAppSave").onclick = async function() {
      var btn = document.getElementById("xAppSave");
      var cid = (document.getElementById("xAppCid").value || "").trim();
      var cs = (document.getElementById("xAppCsec").value || "").trim();
      if (!cid || !cs) return alert("Client ID and Client Secret required.");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify({ op: "set_app_credentials", provider: "x", client_id: cid, client_secret: cs })
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "save failed");
        document.getElementById("xAppCsec").value = "";
        await refreshXAppStatus();
        btn.textContent = "Saved";
        setTimeout(function() { btn.textContent = "Save to Vault"; btn.disabled = false; }, 1500);
      } catch(e) {
        alert(e.message || "save failed");
        btn.disabled = false;
        btn.textContent = "Save to Vault";
      }
    };
    document.getElementById("xConnect").onclick = async function() {
      var btn = document.getElementById("xConnect");
      btn.disabled = true;
      btn.textContent = "Redirecting...";
      try {
        var lab = (document.getElementById("xLabel").value || "").trim();
        var body = { provider: "x" };
        if (lab) body.label = lab;
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify(body)
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "start failed");
        if (j.authorize_url) location.href = j.authorize_url;
      } catch(e) {
        alert(e.message || "Error");
        btn.disabled = false;
        btn.textContent = "Connect X";
      }
    };

    showXAppCardIfOwner().then(refreshXAppStatus);
    showIgAppCardIfOwner().then(refreshIgAppStatus);

    document.getElementById("igAppSave").onclick = async function() {
      var btn = document.getElementById("igAppSave");
      var cid = (document.getElementById("igAppCid").value || "").trim();
      var cs = (document.getElementById("igAppCsec").value || "").trim();
      if (!cid || !cs) return alert("App ID and App Secret required.");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify({ op: "set_app_credentials", provider: "instagram", client_id: cid, client_secret: cs })
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "save failed");
        document.getElementById("igAppCsec").value = "";
        await refreshIgAppStatus();
        btn.textContent = "Saved";
        setTimeout(function() { btn.textContent = "Save to Vault"; btn.disabled = false; }, 1500);
      } catch(e) {
        alert(e.message || "save failed");
        btn.disabled = false;
        btn.textContent = "Save to Vault";
      }
    };
    async function refreshIgAppStatus() {
      var statusEl = document.getElementById("igAppStatus");
      var hint = document.getElementById("igConnectHint");
      var connectBtn = document.getElementById("igConnect");
      var configured = false;
      try {
        var r = await fetch(location.origin + "/rest/v1/rpc/integration_provider_app_configured", {
          method: "POST",
          headers: restHeaders(),
          body: JSON.stringify({ p_provider: "instagram" })
        });
        if (r.ok) { var j = await r.json(); configured = !!j; }
      } catch (_) {}
      if (configured) {
        statusEl.textContent = "Configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-emerald-900/40 text-emerald-300";
        connectBtn.disabled = false;
        hint.style.display = "none";
      } else {
        statusEl.textContent = "Not configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400";
        connectBtn.disabled = true;
        hint.style.display = "block";
      }
    }
    async function showIgAppCardIfOwner() {
      var card = document.getElementById("igAppCredCard");
      try {
        var r = await fetch(location.origin + "/rest/v1/provider_app_secrets?select=provider&limit=1", {
          headers: restHeaders()
        });
        if (r.ok) card.style.display = "block";
      } catch (_) {}
    }
    document.getElementById("igConnect").onclick = async function() {
      var btn = document.getElementById("igConnect");
      btn.disabled = true;
      btn.textContent = "Redirecting...";
      try {
        var lab = (document.getElementById("igLabel").value || "").trim();
        var body = { provider: "instagram" };
        if (lab) body.label = lab;
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify(body)
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "start failed");
        if (j.authorize_url) location.href = j.authorize_url;
      } catch(e) {
        alert(e.message || "Error");
        btn.disabled = false;
        btn.textContent = "Connect Instagram";
      }
    };

    showTiktokAppCardIfOwner().then(refreshTiktokAppStatus);
    document.getElementById("tiktokAppSave").onclick = async function() {
      var btn = document.getElementById("tiktokAppSave");
      var cid = (document.getElementById("tiktokAppKey").value || "").trim();
      var cs = (document.getElementById("tiktokAppSec").value || "").trim();
      if (!cid || !cs) return alert("Client Key and Client Secret required.");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify({ op: "set_app_credentials", provider: "tiktok", client_id: cid, client_secret: cs })
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "save failed");
        document.getElementById("tiktokAppSec").value = "";
        await refreshTiktokAppStatus();
        btn.textContent = "Saved";
        setTimeout(function() { btn.textContent = "Save to Vault"; btn.disabled = false; }, 1500);
      } catch(e) {
        alert(e.message || "save failed");
        btn.disabled = false;
        btn.textContent = "Save to Vault";
      }
    };
    async function refreshTiktokAppStatus() {
      var statusEl = document.getElementById("tiktokAppStatus");
      var hint = document.getElementById("tiktokConnectHint");
      var connectBtn = document.getElementById("tiktokConnect");
      var configured = false;
      try {
        var r = await fetch(location.origin + "/rest/v1/rpc/integration_provider_app_configured", {
          method: "POST",
          headers: restHeaders(),
          body: JSON.stringify({ p_provider: "tiktok" })
        });
        if (r.ok) { var j = await r.json(); configured = !!j; }
      } catch (_) {}
      if (configured) {
        statusEl.textContent = "Configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-emerald-900/40 text-emerald-300";
        connectBtn.disabled = false;
        hint.style.display = "none";
      } else {
        statusEl.textContent = "Not configured";
        statusEl.className = "text-xs px-2 py-0.5 rounded-full bg-gray-800 text-gray-400";
        connectBtn.disabled = true;
        hint.style.display = "block";
      }
    }
    async function showTiktokAppCardIfOwner() {
      var card = document.getElementById("tiktokAppCredCard");
      try {
        var r = await fetch(location.origin + "/rest/v1/provider_app_secrets?select=provider&limit=1", {
          headers: restHeaders()
        });
        if (r.ok) card.style.display = "block";
      } catch (_) {}
    }
    document.getElementById("tiktokConnect").onclick = async function() {
      var btn = document.getElementById("tiktokConnect");
      btn.disabled = true;
      btn.textContent = "Redirecting...";
      try {
        var lab = (document.getElementById("tiktokLabel").value || "").trim();
        var body = { provider: "tiktok" };
        if (lab) body.label = lab;
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify(body)
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "start failed");
        if (j.authorize_url) location.href = j.authorize_url;
      } catch(e) {
        alert(e.message || "Error");
        btn.disabled = false;
        btn.textContent = "Connect TikTok";
      }
    };

    init().catch(function(e) {
      document.getElementById("gate").textContent = e.message || String(e);
    });
  </script>
</body>
</html>`;

export const HTML_INTEGRATIONS = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Integrations · Chytr</title>
  ${TAILWIND_SESSION}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${HEADER_ACCOUNT_APP}
  <div class="max-w-3xl mx-auto px-4 py-10">
    <div id="gate" class="text-red-400 text-sm mb-4"></div>
    <div id="flash" style="display:none" class="mb-4 text-sm rounded-lg px-4 py-2.5 border"></div>

    <section id="main" style="display:none">
      <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl mb-6">
        <div class="flex items-center gap-3 mb-1">
          <svg class="w-5 h-5 text-gray-400" viewBox="0 0 24 24" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
          <h2 class="text-lg font-semibold text-white">Google</h2>
        </div>
        <p class="text-gray-400 text-sm mb-4">Gmail · Calendar · Drive (read-only). Tokens stored in Vault.</p>
        <div class="flex gap-3 items-end">
          <div class="flex-1">
            <label class="block text-xs text-gray-400 mb-1">Label (optional)</label>
            <input id="label" placeholder="e.g. Work"
              class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          </div>
          <button type="button" id="connect"
            class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors whitespace-nowrap">
            Connect Google
          </button>
        </div>
      </div>

      <div class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl">
        <h3 class="text-base font-semibold text-white mb-4">Connected accounts</h3>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left text-gray-400 border-b border-gray-800">
                <th class="pb-2 font-medium">Provider</th>
                <th class="pb-2 font-medium">Account</th>
                <th class="pb-2 font-medium">Label</th>
                <th class="pb-2 font-medium">Connected</th>
                <th class="pb-2"></th>
              </tr>
            </thead>
            <tbody id="rows" class="divide-y divide-gray-800"></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>
  <script>
    window.CB_SUPABASE_ANON = window.CB_SUPABASE_ANON || "";
    function authUiUrl(page) {
      return location.origin + "/functions/v1/auth-pages?page=" + encodeURIComponent(page);
    }
    function restHeaders() {
      return {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "apikey": window.CB_SUPABASE_ANON,
        "Authorization": "Bearer " + sessionStorage.getItem("access_token")
      };
    }
    const tok = function () { return sessionStorage.getItem("access_token"); };
    document.getElementById("hdrSignOut").onclick = function() {
      sessionStorage.removeItem("access_token");
      sessionStorage.removeItem("refresh_token");
      location.href = authUiUrl("signin");
    };
    document.getElementById("crumbHome").onclick = function() {
      location.href = location.origin + "/functions/v1/home-pages?page=home";
    };
    document.getElementById("crumbCockpit").onclick = function() {
      location.href = location.origin + "/functions/v1/cockpit-pages?page=home";
    };
    document.getElementById("crumbVoice").onclick = function() {
      location.href = location.origin + "/functions/v1/voice-pages?page=voice";
    };
    var flashEl = document.getElementById("flash");
    var qs = new URLSearchParams(location.search);
    if (qs.get("ok") === "1") {
      flashEl.style.display = "block";
      flashEl.className = "mb-4 text-sm rounded-lg px-4 py-2.5 border bg-emerald-900/30 border-emerald-800 text-emerald-400";
      var pConn2 = qs.get("provider") === "x" ? "X" : qs.get("provider") === "instagram" ? "Instagram" : qs.get("provider") === "tiktok" ? "TikTok" : "Google";
      flashEl.textContent = pConn2 + " account connected successfully.";
    } else if (qs.get("err")) {
      flashEl.style.display = "block";
      flashEl.className = "mb-4 text-sm rounded-lg px-4 py-2.5 border bg-red-900/30 border-red-800 text-red-400";
      flashEl.textContent = "Error: " + (qs.get("err") || "unknown");
    }
    async function init() {
      if (!window.CB_SUPABASE_ANON) {
        document.getElementById("gate").textContent = "Missing anon key config.";
        return;
      }
      if (!tok()) {
        document.getElementById("gate").innerHTML = 'No session — <a href="' + authUiUrl("signin") + '" class="underline text-indigo-400">Sign in</a>.';
        return;
      }
      document.getElementById("main").style.display = "block";
      try {
        var uRes = await fetch(location.origin + "/auth/v1/user", {
          headers: { "apikey": window.CB_SUPABASE_ANON, "Authorization": "Bearer " + tok() }
        });
        if (uRes.ok) {
          var u = await uRes.json();
          var email = (u.user && u.user.email) || u.email || "";
          var hel = document.getElementById("hdrEmail");
          if (hel && email) hel.textContent = email;
        }
      } catch (_) {}
      await load();
    }
    async function load() {
      var u = new URL(location.origin + "/rest/v1/user_provider_connections");
      u.searchParams.set("select", "id,provider,label,account_email,created_at");
      u.searchParams.set("provider", "in.(google,x,instagram,tiktok)");
      u.searchParams.set("order", "created_at.desc");
      u.searchParams.set("revoked_at", "is.null");
      var r = await fetch(u.toString(), { headers: restHeaders() });
      var data = await r.json();
      if (!r.ok) throw new Error((data && data.message) || "list failed");
      var tb = document.getElementById("rows");
      tb.innerHTML = "";
      if (!data || data.length === 0) {
        var emptyTr = document.createElement("tr");
        var emptyTd = document.createElement("td");
        emptyTd.colSpan = 5;
        emptyTd.className = "py-4 text-gray-500 text-sm text-center";
        emptyTd.textContent = "No accounts connected yet.";
        emptyTr.appendChild(emptyTd);
        tb.appendChild(emptyTr);
        return;
      }
      for (var i = 0; i < data.length; i++) {
        var c = data[i];
        var tr = document.createElement("tr");
        tr.className = "text-gray-300";
        var providerLabel2 = c.provider === "x" ? "X" : c.provider === "instagram" ? "Instagram" : c.provider === "tiktok" ? "TikTok" : "Google";
        var account2 = (c.provider === "x" || c.provider === "instagram") ? ("@" + (c.account_email || "")) : (c.account_email || "—");
        var cells = [providerLabel2, account2, c.label || "—", c.created_at ? new Date(c.created_at).toLocaleDateString() : ""];
        cells.forEach(function(txt) {
          var td = document.createElement("td");
          td.className = "py-2.5 pr-4";
          td.textContent = txt;
          tr.appendChild(td);
        });
        var t3 = document.createElement("td");
        t3.className = "py-2.5 text-right";
        var b = document.createElement("button");
        b.textContent = "Disconnect";
        b.className = "text-red-400 hover:text-red-300 text-xs transition-colors";
        b.setAttribute("data-id", c.id);
        t3.appendChild(b);
        tr.appendChild(t3);
        tb.appendChild(tr);
      }
      tb.querySelectorAll("button[data-id]").forEach(function(btn) {
        btn.onclick = (function(id) {
          return async function() {
            btn.disabled = true;
            btn.textContent = "Disconnecting...";
            var r2 = await fetch(location.origin + "/functions/v1/oauth-integrations", {
              method: "POST",
              headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
              body: JSON.stringify({ op: "revoke", connection_id: id })
            });
            var j2 = await r2.json();
            if (!r2.ok) { alert(j2.error || "revoke failed"); btn.disabled = false; btn.textContent = "Disconnect"; return; }
            await load();
          };
        })(btn.getAttribute("data-id"));
      });
    }
    document.getElementById("connect").onclick = async function() {
      var btn = document.getElementById("connect");
      btn.disabled = true;
      btn.textContent = "Redirecting...";
      try {
        var lab = document.getElementById("label").value;
        var r = await fetch(location.origin + "/functions/v1/oauth-integrations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": "Bearer " + tok() },
          body: JSON.stringify(lab && String(lab).trim() ? { label: String(lab).trim() } : {})
        });
        var j = await r.json();
        if (!r.ok) throw new Error(j.error || "start failed");
        if (j.authorize_url) location.href = j.authorize_url;
      } catch(e) {
        document.getElementById("gate").textContent = e.message || "Error";
        btn.disabled = false;
        btn.textContent = "Connect Google";
      }
    };
    init().catch(function(e) {
      document.getElementById("gate").textContent = e.message || String(e);
    });
  </script>
</body>
</html>`;

export const HTML_CONSENT = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize app · Chytr</title>
  ${TAILWIND_SESSION}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${HEADER_CONSOLE}
  <div class="max-w-lg mx-auto px-4 py-12">
    <div id="gate" class="text-red-400 text-sm mb-4"></div>
    <div id="loading" class="text-gray-400 text-sm">Loading…</div>
    <div id="panel" style="display:none" class="bg-gray-900 border border-gray-800 rounded-2xl p-6 shadow-xl">
      <h1 class="text-xl font-semibold text-white mb-2">Connect this app</h1>
      <p class="text-gray-400 text-sm mb-4" id="clientLine"></p>
      <p class="text-gray-500 text-xs mb-4 break-all" id="redirectLine"></p>
      <p class="text-gray-400 text-sm mb-6" id="scopeLine"></p>
      <div class="flex gap-3">
        <button type="button" id="approve"
          class="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg py-2.5 text-sm transition-colors">
          Approve
        </button>
        <button type="button" id="deny"
          class="flex-1 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-medium rounded-lg py-2.5 text-sm transition-colors">
          Deny
        </button>
      </div>
    </div>
  </div>
  <script type="module">
    import { createClient } from "https://esm.sh/@supabase/supabase-js@2.104.1";

    const qs = new URLSearchParams(location.search);
    let authorizationId = qs.get("authorization_id");
    if (!authorizationId) {
      const m1 = location.search.match(/[?&]authorization_id=([^&?]+)/);
      if (m1) authorizationId = m1[1] ?? null;
    }
    if (!authorizationId) {
      const p = qs.get("page");
      if (p && p.includes("authorization_id=")) {
        const m2 = p.match(/authorization_id=([^&?]+)/);
        if (m2) authorizationId = m2[1] ?? null;
      }
    }
    const consentUrl =
      location.origin + "/functions/v1/auth-pages?authorization_id=" +
      encodeURIComponent(authorizationId || "");
    const signinUrl =
      location.origin + "/functions/v1/auth-pages?page=signin&next=" + encodeURIComponent(consentUrl);

    function showErr(msg) {
      document.getElementById("loading").style.display = "none";
      document.getElementById("gate").textContent = msg;
    }

    async function main() {
      if (!authorizationId) {
        showErr("Missing authorization_id.");
        return;
      }
      const supabase = createClient(window.CB_SUPABASE_URL, window.CB_SUPABASE_ANON, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      });
      const rt = sessionStorage.getItem("refresh_token") || "";
      const at = sessionStorage.getItem("access_token") || "";
      if (at) {
        await supabase.auth.setSession({ access_token: at, refresh_token: rt });
      }
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        location.href = signinUrl;
        return;
      }

      const { data: details, error: dErr } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (dErr || !details) {
        showErr(dErr?.message || "Could not load authorization request.");
        return;
      }

      document.getElementById("loading").style.display = "none";
      document.getElementById("panel").style.display = "block";
      const clientName = details.client?.name || details.client?.client_id || "Unknown client";
      document.getElementById("clientLine").textContent = "App: " + clientName;
      document.getElementById("redirectLine").textContent =
        "Redirect: " + (details.redirect_uri || details.redirect_url || "");
      const sc = Array.isArray(details.scopes) ? details.scopes.join(", ") : String(details.scope || "");
      document.getElementById("scopeLine").textContent = sc ? "Scopes: " + sc : "";

      document.getElementById("approve").onclick = async function () {
        document.getElementById("approve").disabled = true;
        document.getElementById("deny").disabled = true;
        const { data, error } = await supabase.auth.oauth.approveAuthorization(authorizationId);
        if (error) {
          showErr(error.message || "Approve failed");
          document.getElementById("approve").disabled = false;
          document.getElementById("deny").disabled = false;
          return;
        }
        const url = data?.redirect_to || data?.redirect_url;
        if (url) window.location.href = url;
        else showErr("No redirect URL returned.");
      };
      document.getElementById("deny").onclick = async function () {
        document.getElementById("approve").disabled = true;
        document.getElementById("deny").disabled = true;
        const { data, error } = await supabase.auth.oauth.denyAuthorization(authorizationId);
        if (error) {
          showErr(error.message || "Deny failed");
          return;
        }
        const url = data?.redirect_to || data?.redirect_url;
        if (url) window.location.href = url;
        else showErr("No redirect URL returned.");
      };
    }
    main().catch(function (e) {
      showErr(e.message || String(e));
    });
  </script>
</body>
</html>`;
