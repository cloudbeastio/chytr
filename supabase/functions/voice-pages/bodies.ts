/**
 * Voice agent embed HTML (sync with web/public-auth/voice when editing).
 * NAV RULE: onclick navigation only.
 */

const TAILWIND = `<script src="https://cdn.tailwindcss.com"></script>`;

const AUTH_HELPERS = `
  <script>
  window._cbAuth = (function() {
    function getToken() { return sessionStorage.getItem("access_token") || ""; }
    function getRefresh() { return sessionStorage.getItem("refresh_token") || ""; }
    function saveTokens(at, rt) {
      if (at) sessionStorage.setItem("access_token", at);
      if (rt) sessionStorage.setItem("refresh_token", rt);
    }
    async function refresh() {
      var rt = getRefresh();
      if (!rt) return false;
      try {
        var r = await fetch(window.CB_SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          headers: { apikey: window.CB_SUPABASE_ANON, "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: rt })
        });
        if (!r.ok) return false;
        var d = await r.json();
        if (d.access_token) { saveTokens(d.access_token, d.refresh_token); return true; }
        return false;
      } catch(e) { return false; }
    }
    async function apiFetch(url, opts, retry) {
      opts = opts || {};
      opts.headers = Object.assign({ apikey: window.CB_SUPABASE_ANON, Authorization: "Bearer " + getToken(), Accept: "application/json" }, opts.headers || {});
      var r = await fetch(url, opts);
      if (r.status === 401 && retry !== false) {
        var ok = await refresh();
        if (ok) return apiFetch(url, Object.assign({}, opts, { headers: null }), false);
        location.href = location.origin + "/functions/v1/auth-pages?page=signin&next=" + encodeURIComponent(location.href);
        return new Response("redirecting", { status: 302 });
      }
      return r;
    }
    async function restPost(base, path, body) {
      var r = await apiFetch(base + "/rest/v1/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify(body)
      });
      if (!r.ok) throw new Error("HTTP " + r.status + ": " + await r.text());
      return r.json();
    }
    async function restGet(base, pathWithQuery) {
      var r = await apiFetch(base + "/rest/v1/" + pathWithQuery);
      if (!r.ok) throw new Error("HTTP " + r.status + ": " + await r.text());
      return r.json();
    }
    return { apiFetch: apiFetch, restPost: restPost, restGet: restGet };
  })();
  </script>`;

const SESSION_GATE = `
  <script>
    (function () {
      var tok = sessionStorage.getItem("access_token");
      if (!tok) {
        location.href = location.origin + "/functions/v1/auth-pages?page=signin&next=" + encodeURIComponent(location.href);
      }
    })();
  </script>`;

export const HTML_VOICE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Voice · Chytr</title>
  ${TAILWIND}
</head>
<body class="bg-gray-950 min-h-screen text-gray-100">
  ${SESSION_GATE}
  ${AUTH_HELPERS}
  <header class="bg-gray-900 border-b border-gray-800">
    <div class="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
      <div class="flex items-center gap-3">
        <span class="text-white font-semibold text-lg tracking-tight">Chytr</span>
        <span class="bg-indigo-600 text-white text-xs font-medium px-2 py-0.5 rounded-full">Console</span>
      </div>
      <div class="text-right text-sm">
        <div id="hdrEmail" class="text-gray-300"></div>
        <button type="button" id="hdrSignOut" class="text-xs text-gray-500 hover:text-red-400 mt-0.5">Sign out</button>
      </div>
    </div>
    <div class="max-w-5xl mx-auto px-4 pb-3 text-xs text-gray-500 border-b border-gray-800/80 flex flex-wrap gap-x-3 gap-y-1 items-center">
      <button type="button" id="crumbHome" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Home</button>
      <span class="text-gray-600">·</span>
      <button type="button" id="crumbCockpit" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Cockpit</button>
      <span class="text-gray-600">·</span>
      <button type="button" id="crumbAccount" class="text-indigo-400 hover:text-indigo-300 bg-transparent border-0 cursor-pointer p-0 font-inherit">Account</button>
      <span class="mx-1 text-gray-600">›</span>
      <span class="text-gray-400">Voice</span>
    </div>
  </header>

  <div class="max-w-3xl mx-auto px-4 py-6">
    <div class="flex gap-1 mb-6 border-b border-gray-800">
      <button type="button" id="tabCurrent"
        class="tab-btn px-4 py-2 text-sm font-medium rounded-t-lg border-b-2 border-indigo-500 text-white bg-gray-900/80">
        Current Chat
      </button>
      <button type="button" id="tabHistory"
        class="tab-btn px-4 py-2 text-sm font-medium rounded-t-lg border-b-2 border-transparent text-gray-400 hover:text-white">
        Chat Histories
      </button>
    </div>

    <div id="panelCurrent">
      <div id="statusBar" class="text-center text-sm text-gray-400 mb-1">Initializing…</div>
      <p id="voiceModelLabel" class="text-center text-xs text-gray-600 mb-4">Realtime model: grok-voice-think-fast-1.0</p>
      <div class="flex flex-wrap gap-3 justify-center mb-6">
        <button type="button" id="btnNewSession"
          class="text-indigo-300 hover:text-white text-sm border border-indigo-700 bg-indigo-950/40 rounded-lg px-4 py-2">
          New session
        </button>
        <button type="button" id="btnMic"
          class="w-24 h-24 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-4xl shadow-lg disabled:opacity-40">
          Mic
        </button>
      </div>
      <div id="errBox" class="hidden bg-red-900/30 border border-red-800 text-red-300 rounded-xl px-4 py-3 text-sm mb-4"></div>
      <div id="transcript" class="bg-gray-900 border border-gray-800 rounded-2xl p-4 min-h-[200px] max-h-[360px] overflow-y-auto text-sm space-y-2"></div>
      <div class="mt-6 flex gap-3 justify-center">
        <button type="button" id="btnEnd" class="text-gray-400 hover:text-white text-sm border border-gray-700 rounded-lg px-4 py-2">End session</button>
      </div>
    </div>

    <div id="panelHistory" class="hidden">
      <p class="text-gray-500 text-sm mb-4">Open a past conversation to view transcript and continue talking (same chat log).</p>
      <div id="historyList" class="space-y-2 max-h-[480px] overflow-y-auto"></div>
      <div id="historyEmpty" class="text-gray-500 text-sm py-8 text-center hidden">No voice chats yet.</div>
      <button type="button" id="btnRefreshHistory"
        class="mt-4 text-gray-400 hover:text-white text-sm border border-gray-700 rounded-lg px-4 py-2">
        Refresh
      </button>
    </div>
  </div>

  <script>
  (function() {
    var BASE = window.CB_SUPABASE_URL;
    var auth = window._cbAuth;
    var SAMPLE_RATE = 24000;
    var VOICE_MODEL = "grok-voice-think-fast-1.0";
    /** Server VAD (session.update turn_detection). Docs: x.ai Voice Agent — higher silence_duration_ms waits longer after a pause before end-of-turn; threshold = activation sensitivity 0–1; prefix_padding_ms = ms of audio kept before detected speech. */
    var VAD_SILENCE_MS = 1100;
    var VAD_THRESHOLD = 0.52;
    var VAD_PREFIX_PADDING_MS = 350;
    var ws = null;
    var micCtx = null;
    var proc = null;
    var stream = null;
    var playCtx = null;
    var playHead = 0;
    var playSources = [];
    /** True while Grok has an in-flight assistant response (avoid response.cancel on user follow-up turns). */
    var assistantTurnActive = false;
    var conversationId = null;
    var userId = null;
    var seq = 0;
    var assistantBuf = "";
    var voicePat = "";
    var voiceEphemeral = "";
    var skillCollId = "";
    var rootOrigin = location.origin;

    function wireHeaderNav() {
      document.getElementById("crumbHome").onclick = function() {
        location.href = rootOrigin + "/functions/v1/home-pages?page=home";
      };
      document.getElementById("crumbCockpit").onclick = function() {
        location.href = rootOrigin + "/functions/v1/cockpit-pages?page=home";
      };
      document.getElementById("crumbAccount").onclick = function() {
        location.href = rootOrigin + "/functions/v1/auth-pages?page=account";
      };
      document.getElementById("hdrSignOut").onclick = function() {
        sessionStorage.removeItem("access_token");
        sessionStorage.removeItem("refresh_token");
        location.href = rootOrigin + "/functions/v1/auth-pages?page=signin";
      };
    }
    async function loadHdrEmail() {
      try {
        var r = await auth.apiFetch(BASE + "/auth/v1/user");
        if (!r.ok) return;
        var j = await r.json();
        var em = (j.user && j.user.email) || j.email || "";
        var el = document.getElementById("hdrEmail");
        if (el && em) el.textContent = em;
      } catch(e) {}
    }

    function setStatus(t) {
      document.getElementById("statusBar").textContent = t;
    }
    function showErr(msg) {
      var e = document.getElementById("errBox");
      e.textContent = msg;
      e.classList.remove("hidden");
    }
    function appendLine(role, text) {
      var el = document.createElement("div");
      el.className = role === "user" ? "text-emerald-300" : "text-gray-200";
      el.textContent = (role === "user" ? "You: " : "Assistant: ") + text;
      document.getElementById("transcript").appendChild(el);
      el.scrollIntoView({ block: "nearest" });
    }

    function truncJson(val, maxLen) {
      var m = maxLen || 220;
      try {
        var s = typeof val === "string" ? val : JSON.stringify(val);
        if (s.length > m) return s.slice(0, m) + "…";
        return s;
      } catch(e) {
        return String(val);
      }
    }

    function appendToolLine(title, detail) {
      var el = document.createElement("div");
      el.className = "text-amber-300 text-xs border-l-2 border-amber-500 pl-2 py-1 font-mono";
      el.textContent = title + (detail ? " · " + detail : "");
      document.getElementById("transcript").appendChild(el);
      el.scrollIntoView({ block: "nearest" });
    }

    function extractEphemeralSecret(payload) {
      if (!payload) return "";
      if (typeof payload === "string") return payload;
      if (typeof payload !== "object") return "";
      var o = payload;
      if (typeof o.client_secret === "string") return o.client_secret;
      if (typeof o.client_secret === "object" && o.client_secret && typeof o.client_secret.value === "string") return o.client_secret.value;
      if (typeof o.value === "string") return o.value;
      if (typeof o.secret === "string") return o.secret;
      return "";
    }

    function floatToBase64Pcm16(float32) {
      var pcm = new Int16Array(float32.length);
      for (var i = 0; i < float32.length; i++) {
        var s = Math.max(-1, Math.min(1, float32[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
      var bytes = new Uint8Array(pcm.buffer);
      var bin = "";
      for (var j = 0; j < bytes.length; j++) bin += String.fromCharCode(bytes[j]);
      return btoa(bin);
    }

    function downsampleToRate(float32, fromRate, toRate) {
      if (fromRate === toRate) return float32;
      var ratio = fromRate / toRate;
      var outLen = Math.max(1, Math.floor(float32.length / ratio));
      var out = new Float32Array(outLen);
      for (var i = 0; i < outLen; i++) {
        var srcIdx = i * ratio;
        var i0 = srcIdx | 0;
        var i1 = Math.min(i0 + 1, float32.length - 1);
        var f = srcIdx - i0;
        out[i] = float32[i0] * (1 - f) + float32[i1] * f;
      }
      return out;
    }

    function base64ToFloat32Pcm16(b64) {
      var bin = atob(b64);
      var byteLen = bin.length;
      if (byteLen < 2) return new Float32Array(0);
      var n = Math.floor(byteLen / 2);
      var out = new Float32Array(n);
      for (var i = 0; i < n; i++) {
        var lo = bin.charCodeAt(i * 2);
        var hi = bin.charCodeAt(i * 2 + 1);
        var s = lo | (hi << 8);
        if (s > 32767) s -= 65536;
        out[i] = s / 32768.0;
      }
      return out;
    }

    function ensurePlayCtx() {
      if (playCtx && playCtx.state !== "closed") return playCtx;
      playCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SAMPLE_RATE });
      playHead = 0;
      return playCtx;
    }

    function stopAssistantPlayback() {
      playSources.forEach(function(s) {
        try { s.stop(0); } catch(e) {}
      });
      playSources = [];
      playHead = 0;
    }

    function scheduleAssistantPcm(float32) {
      if (!float32 || float32.length === 0) return;
      var ctx = ensurePlayCtx();
      if (ctx.state === "suspended") ctx.resume().catch(function() {});
      var buf = ctx.createBuffer(1, float32.length, SAMPLE_RATE);
      buf.getChannelData(0).set(float32);
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      var now = ctx.currentTime;
      if (playHead < now) playHead = now;
      src.start(playHead);
      playHead += float32.length / SAMPLE_RATE;
      playSources.push(src);
      src.onended = function() {
        var ix = playSources.indexOf(src);
        if (ix >= 0) playSources.splice(ix, 1);
      };
    }

    async function logMessage(role, content) {
      if (!conversationId || !content) return;
      seq += 1;
      try {
        await auth.restPost(BASE, "voice_messages", {
          conversation_id: conversationId,
          role: role,
          content: content,
          sequence: seq
        });
      } catch(e) { console.warn("logMessage", e); }
    }

    function clearTranscript() {
      document.getElementById("transcript").innerHTML = "";
    }

    function formatDt(iso) {
      if (!iso) return "";
      try {
        return new Date(iso).toLocaleString();
      } catch(e) {
        return String(iso);
      }
    }

    function showTab(which) {
      var cur = document.getElementById("panelCurrent");
      var hist = document.getElementById("panelHistory");
      var bCur = document.getElementById("tabCurrent");
      var bHist = document.getElementById("tabHistory");
      var on = "tab-btn px-4 py-2 text-sm font-medium rounded-t-lg border-b-2 border-indigo-500 text-white bg-gray-900/80";
      var off = "tab-btn px-4 py-2 text-sm font-medium rounded-t-lg border-b-2 border-transparent text-gray-400 hover:text-white";
      if (which === "history") {
        cur.classList.add("hidden");
        hist.classList.remove("hidden");
        bCur.className = off;
        bHist.className = on;
        loadHistoryList();
      } else {
        hist.classList.add("hidden");
        cur.classList.remove("hidden");
        bHist.className = off;
        bCur.className = on;
      }
    }

    async function fetchVoiceTokens() {
      var vr = await auth.apiFetch(BASE + "/functions/v1/voice-token", { method: "POST" });
      if (!vr.ok) throw new Error("voice-token " + (await vr.text()));
      var vt = await vr.json();
      voiceEphemeral = extractEphemeralSecret(vt.client_secret);
      voicePat = vt.pat;
      skillCollId = vt.skill_collection_id || "";
      if (!voiceEphemeral || !voicePat) throw new Error("missing ephemeral or pat");
    }

    async function createNewConversationRow() {
      var convRows = await auth.restPost(BASE, "voice_conversations", {
        user_id: userId,
        title: "Voice session",
        metadata: { source: "voice-pages" }
      });
      var conv = Array.isArray(convRows) ? convRows[0] : convRows;
      conversationId = conv.id;
      seq = 0;
    }

    function attachRealtimeSocket() {
      assistantTurnActive = false;
      var sessionConfigSent = false;
      function sendSessionUpdateOnce() {
        if (sessionConfigSent || !ws || ws.readyState !== 1) return;
        sessionConfigSent = true;
        var tools = [
          { type: "mcp", server_url: rootOrigin + "/functions/v1/mcp", server_label: "chytr", authorization: "Bearer " + voicePat }
        ];
        if (skillCollId) {
          tools.unshift({ type: "file_search", vector_store_ids: [skillCollId], max_num_results: 5 });
        }
        ws.send(JSON.stringify({
          type: "session.update",
          session: {
            voice: "ara",
            instructions: "You are a Chytr CRM assistant. Help the user find contacts, accounts, deals, and activity history. Be concise and professional.",
            turn_detection: {
              type: "server_vad",
              threshold: VAD_THRESHOLD,
              silence_duration_ms: VAD_SILENCE_MS,
              prefix_padding_ms: VAD_PREFIX_PADDING_MS
            },
            audio: {
              input: { format: { type: "audio/pcm", rate: SAMPLE_RATE } },
              output: { format: { type: "audio/pcm", rate: SAMPLE_RATE } }
            },
            tools: tools
          }
        }));
      }
      try {
        if (ws) ws.close();
      } catch(e) {}
      ws = new WebSocket(
        "wss://api.x.ai/v1/realtime?model=" + encodeURIComponent(VOICE_MODEL),
        ["xai-client-secret." + voiceEphemeral]
      );

      ws.onopen = function() {
        setStatus("Connected…");
        setTimeout(sendSessionUpdateOnce, 0);
      };

      ws.onmessage = function(ev) {
        try {
          var evo = JSON.parse(ev.data);
          var t = evo.type || "";
          if (t === "session.created") {
            sendSessionUpdateOnce();
            setStatus("Session ready — tap Mic to talk");
            var ml = document.getElementById("voiceModelLabel");
            if (ml) ml.textContent = "Realtime model: " + VOICE_MODEL;
            return;
          }
          if (t === "session.updated") {
            setStatus("Session ready — tap Mic to talk");
            return;
          }
          if (t === "response.created") {
            assistantTurnActive = true;
            return;
          }
          if (t === "response.function_call_arguments.done") {
            var fn = evo.name || (evo.item && evo.item.name) || "function";
            appendToolLine("Tool call", String(fn) + " " + truncJson(evo.arguments, 200));
            return;
          }
          if (t === "response.mcp_call_arguments.done") {
            var mcpName = evo.name || evo.tool_name || evo.tool || "mcp";
            var mcpArgs = evo.arguments !== undefined ? evo.arguments : (evo.args !== undefined ? evo.args : evo.input);
            appendToolLine("MCP tool", String(mcpName) + " " + truncJson(mcpArgs, 200));
            return;
          }
          if (t === "response.mcp_call.completed") {
            var okOut = evo.result !== undefined ? evo.result : (evo.output !== undefined ? evo.output : evo);
            appendToolLine("MCP done", truncJson(okOut, 280));
            return;
          }
          if (t === "response.mcp_call.failed") {
            appendToolLine("MCP failed", truncJson(evo.error || evo, 220));
            return;
          }
          if (t === "mcp_list_tools.completed") {
            appendToolLine("MCP", "tools discovery completed");
            return;
          }
          if (t === "mcp_list_tools.failed") {
            appendToolLine("MCP tools failed", truncJson(evo.error || evo, 180));
            return;
          }
          if (t === "input_audio_buffer.speech_started") {
            var shouldBargeIn = assistantTurnActive || playSources.length > 0;
            if (shouldBargeIn) {
              try { ws.send(JSON.stringify({ type: "response.cancel" })); } catch(e0) {}
              stopAssistantPlayback();
            }
            return;
          }
          if (t === "response.output_audio.delta") {
            var pd = evo.delta;
            if (typeof pd === "string" && pd.length) {
              try {
                scheduleAssistantPcm(base64ToFloat32Pcm16(pd));
              } catch(e1) { console.warn("output_audio.delta", e1); }
            }
          }
          if (t === "response.text.delta" || t === "response.output_text.delta" || t === "response.output_audio_transcript.delta") {
            assistantBuf += evo.delta || "";
          }
          if (t === "response.output_audio_transcript.done") {
            var fin = (typeof evo.transcript === "string" ? evo.transcript : "").trim() || assistantBuf.trim();
            assistantBuf = "";
            if (fin) {
              appendLine("assistant", fin);
              logMessage("assistant", fin);
            }
          }
          if (t === "response.done" || t === "response.completed") {
            assistantTurnActive = false;
            if (assistantBuf.trim()) {
              appendLine("assistant", assistantBuf.trim());
              logMessage("assistant", assistantBuf.trim());
              assistantBuf = "";
            }
          }
          if (t === "conversation.item.input_audio_transcription.completed") {
            var tr = typeof evo.transcript === "string" ? evo.transcript : "";
            if (tr) {
              appendLine("user", tr);
              logMessage("user", tr);
            }
          }
          if (t === "error") {
            var errPart = evo.error != null ? evo.error : evo;
            var errMsg = typeof errPart === "string" ? errPart : JSON.stringify(errPart);
            showErr(errMsg);
          }
        } catch(e) { console.warn(e); }
      };

      ws.onerror = function() { showErr("WebSocket error"); };
      ws.onclose = function() { setStatus("Disconnected"); };
    }

    async function loadHistoryList() {
      if (!userId) return;
      try {
        var path = "voice_conversations?user_id=eq." + encodeURIComponent(userId) +
          "&select=id,title,updated_at,created_at&order=updated_at.desc&limit=50";
        var rows = await auth.restGet(BASE, path);
        var list = document.getElementById("historyList");
        var empty = document.getElementById("historyEmpty");
        list.innerHTML = "";
        if (!rows || rows.length === 0) {
          empty.classList.remove("hidden");
          return;
        }
        empty.classList.add("hidden");
        rows.forEach(function(row) {
          var rowEl = document.createElement("div");
          rowEl.className = "flex items-center justify-between gap-3 bg-gray-900 border border-gray-800 rounded-xl px-4 py-3";
          var left = document.createElement("div");
          left.className = "min-w-0 flex-1";
          var t = document.createElement("div");
          t.className = "text-white text-sm font-medium truncate";
          t.textContent = row.title || "Voice chat";
          var sub = document.createElement("div");
          sub.className = "text-gray-500 text-xs";
          sub.textContent = formatDt(row.updated_at || row.created_at);
          left.appendChild(t);
          left.appendChild(sub);
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "text-indigo-400 hover:text-indigo-200 text-sm shrink-0";
          btn.textContent = "Resume";
          (function(cid) {
            btn.onclick = function() {
              resumeConversation(cid).catch(function(err) {
                showErr(String(err.message || err));
              });
            };
          })(row.id);
          rowEl.appendChild(left);
          rowEl.appendChild(btn);
          list.appendChild(rowEl);
        });
      } catch(e) {
        console.warn("loadHistoryList", e);
      }
    }

    async function resumeConversation(cid) {
      stopMic();
      stopAssistantPlayback();
      assistantBuf = "";
      try {
        if (ws) ws.close();
      } catch(e) {}
      ws = null;
      document.getElementById("errBox").classList.add("hidden");
      setStatus("Loading chat…");
      await fetchVoiceTokens();
      var mq = "voice_messages?conversation_id=eq." + encodeURIComponent(cid) +
        "&select=role,content,sequence&order=sequence.asc";
      var msgs = await auth.restGet(BASE, mq);
      conversationId = cid;
      seq = 0;
      clearTranscript();
      if (Array.isArray(msgs)) {
        msgs.forEach(function(m) {
          appendLine(m.role, m.content);
          seq = Math.max(seq, Number(m.sequence) || 0);
        });
      }
      attachRealtimeSocket();
      showTab("current");
      setStatus("Resumed — tap Mic to talk");
      await loadHistoryList();
    }

    async function newSessionClick() {
      stopMic();
      stopAssistantPlayback();
      assistantBuf = "";
      try {
        if (ws) ws.close();
      } catch(e) {}
      ws = null;
      document.getElementById("errBox").classList.add("hidden");
      setStatus("Starting new session…");
      await fetchVoiceTokens();
      await createNewConversationRow();
      clearTranscript();
      attachRealtimeSocket();
      setStatus("New session — tap Mic to talk");
      await loadHistoryList();
      showTab("current");
    }

    function wireUiOnce() {
      document.getElementById("btnMic").onclick = toggleMic;
      document.getElementById("btnEnd").onclick = endSession;
      document.getElementById("btnNewSession").onclick = function() {
        newSessionClick().catch(function(err) {
          showErr(String(err.message || err));
          setStatus("Error");
        });
      };
      document.getElementById("tabCurrent").onclick = function() { showTab("current"); };
      document.getElementById("tabHistory").onclick = function() { showTab("history"); };
      document.getElementById("btnRefreshHistory").onclick = function() { loadHistoryList(); };
    }

    async function boot() {
      try {
        setStatus("Signing in…");
        var ur = await auth.apiFetch(BASE + "/auth/v1/user");
        if (!ur.ok) throw new Error("auth user");
        var uj = await ur.json();
        userId = (uj.user && uj.user.id) || uj.id;
        if (!userId) throw new Error("no user");

        setStatus("Fetching voice token…");
        await fetchVoiceTokens();
        setStatus("Starting conversation…");
        await createNewConversationRow();
        clearTranscript();
        setStatus("Connecting to voice…");
        attachRealtimeSocket();
        wireUiOnce();
        await loadHdrEmail();
        await loadHistoryList();
      } catch(e) {
        showErr(String(e.message || e));
        setStatus("Error");
      }
    }

    function toggleMic() {
      if (!ws || ws.readyState !== 1) return;
      if (stream) {
        stopMic();
        return;
      }
      startMic();
    }

    function startMic() {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function(s) {
        stream = s;
        micCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SAMPLE_RATE });
        ensurePlayCtx().resume().catch(function() {});
        var src = micCtx.createMediaStreamSource(stream);
        proc = micCtx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = function(e) {
          if (!ws || ws.readyState !== 1) return;
          var input = e.inputBuffer.getChannelData(0);
          var pcm = downsampleToRate(input, micCtx.sampleRate, SAMPLE_RATE);
          var b64 = floatToBase64Pcm16(pcm);
          ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: b64 }));
        };
        src.connect(proc);
        var mute = micCtx.createGain();
        mute.gain.value = 0;
        proc.connect(mute);
        mute.connect(micCtx.destination);
        setStatus("Listening…");
      }).catch(function(e) {
        showErr("Mic: " + e.message);
      });
    }

    function stopMic() {
      try {
        if (proc) { proc.disconnect(); proc = null; }
        if (micCtx) { micCtx.close(); micCtx = null; }
        if (stream) {
          stream.getTracks().forEach(function(t) { t.stop(); });
          stream = null;
        }
        setStatus("Mic off");
      } catch(e) {}
    }

    function endSession() {
      stopMic();
      stopAssistantPlayback();
      try {
        if (playCtx && playCtx.state !== "closed") playCtx.close();
      } catch(e5) {}
      playCtx = null;
      try { if (ws) ws.close(); } catch(e) {}
      ws = null;
      setStatus("Ended");
    }

    wireHeaderNav();
    boot();
  })();
  </script>
</body>
</html>`;
