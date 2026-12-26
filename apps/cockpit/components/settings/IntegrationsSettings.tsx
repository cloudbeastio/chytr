"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiGet, apiSend } from "@/lib/api/client";
import type { ProviderConnection } from "@/lib/cbmain";
import { IntegrationCredentials } from "./IntegrationCredentials";

type ChytrStatus = {
  ok?: boolean;
  base_url?: string | null;
  has_api_key?: boolean;
  has_sync_key?: boolean;
  active?: boolean;
  updated_at?: string | null;
  mirror_rows?: number;
  error?: string;
};

type CursorStatus = {
  ok?: boolean;
  has_api_key?: boolean;
  default_repo_url?: string | null;
  default_model?: string | null;
  updated_at?: string | null;
  error?: string;
};

function randomSyncKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `chysync_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function IntegrationsSettings() {
  const search = useSearchParams();
  const [rows, setRows] = useState<ProviderConnection[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [googleLabel, setGoogleLabel] = useState("");
  const [xLabel, setXLabel] = useState("");
  const [githubLabel, setGithubLabel] = useState("");

  const [chytr, setChytr] = useState<ChytrStatus | null>(null);
  const [chytrUrl, setChytrUrl] = useState("");
  const [chytrApiKey, setChytrApiKey] = useState("");
  const [chytrSyncKey, setChytrSyncKey] = useState("");
  // Inline feedback for the drain-card actions (save / test / backfill). The
  // global error/ok flash renders at the top of the page, off-screen from this
  // card, so results must also surface next to the buttons.
  const [chytrMsg, setChytrMsg] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(null);

  const [cursor, setCursor] = useState<CursorStatus | null>(null);
  const [cursorApiKey, setCursorApiKey] = useState("");
  const [cursorRepo, setCursorRepo] = useState(
    "https://github.com/your-org/your-repo",
  );
  const [cursorModel, setCursorModel] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ connections: ProviderConnection[] }>(
        "/cockpit/api/integrations",
      );
      setRows(res.connections || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadChytr = useCallback(async () => {
    try {
      const res = await apiGet<ChytrStatus>("/cockpit/api/integrations/chytr");
      setChytr(res);
      if (res.base_url) setChytrUrl(res.base_url);
    } catch (e) {
      setChytr({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }, []);

  const loadCursor = useCallback(async () => {
    try {
      const res = await apiGet<CursorStatus>("/cockpit/api/integrations/cursor");
      setCursor(res);
      if (res.default_repo_url) setCursorRepo(res.default_repo_url);
      if (res.default_model) setCursorModel(res.default_model);
    } catch (e) {
      setCursor({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }, []);

  useEffect(() => {
    void load();
    void loadChytr();
    void loadCursor();
  }, [load, loadChytr, loadCursor]);

  useEffect(() => {
    const okParam = search.get("ok");
    const errParam = search.get("err");
    const provider = search.get("provider");
    if (okParam === "1") {
      setOk(`Connected${provider ? ` ${provider}` : ""}.`);
      void load();
    } else if (okParam === "install" && provider === "github") {
      setOk(
        "GitHub App installed on the org. Click Connect GitHub below to authorize wiki writes for your user.",
      );
    } else if (errParam) {
      setError(`OAuth failed: ${errParam}`);
    }
  }, [search, load]);

  async function connect(provider: "google" | "x" | "github", label: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{ authorize_url: string }>(
        "/cockpit/api/integrations/connect",
        "POST",
        {
          provider,
          label: label.trim() || undefined,
          returnTo:
            typeof window !== "undefined"
              ? `${window.location.origin}/settings/integrations`
              : undefined,
        },
      );
      if (!res.authorize_url) throw new Error("no authorize_url");
      window.location.href = res.authorize_url;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend("/cockpit/api/integrations/revoke", "POST", {
        connectionId: id,
      });
      setOk("Disconnected");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveCursor() {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (!cursor?.has_api_key && !cursorApiKey.trim()) {
        setError("Cursor API key required");
        setBusy(false);
        return;
      }
      const res = await apiSend<CursorStatus>(
        "/cockpit/api/integrations/cursor",
        "POST",
        {
          api_key: cursorApiKey.trim() || undefined,
          default_repo_url: cursorRepo.trim() || undefined,
          default_model: cursorModel.trim() || undefined,
        },
      );
      setCursor(res);
      setCursorApiKey("");
      setOk(
        "Cursor Cloud API key saved in Vault. Cloud agents run as your auth user.",
      );
      await loadCursor();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveChytr() {
    if (!chytrUrl.trim()) {
      setError("Chytr base URL required");
      setChytrMsg({ kind: "err", text: "Chytr base URL required" });
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    setChytrMsg(null);
    try {
      const res = await apiSend<ChytrStatus>("/cockpit/api/integrations/chytr", "POST", {
        base_url: chytrUrl.trim(),
        api_key: chytrApiKey.trim() || undefined,
        sync_key: chytrSyncKey.trim() || undefined,
        active: true,
      });
      setChytr(res);
      setChytrApiKey("");
      setChytrSyncKey("");
      const msg =
        "Chytr drain saved in Vault. Paste the same sync key into chytr Vercel as CBMAIN_LOG_SYNC_KEY (and CBMAIN_LOG_SYNC_URL → chytr-log-ingest).";
      setOk(msg);
      setChytrMsg({ kind: "ok", text: msg });
      await loadChytr();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setChytrMsg({ kind: "err", text: msg });
    } finally {
      setBusy(false);
    }
  }

  async function testChytr() {
    setBusy(true);
    setError(null);
    setOk(null);
    setChytrMsg(null);
    try {
      const res = await apiSend<{
        ok: boolean;
        error?: string;
        coverage?: unknown;
        hint?: string;
      }>("/cockpit/api/integrations/chytr/test", "POST");
      if (!res.ok) {
        const msg = res.error || res.hint || "Chytr test failed";
        setError(msg);
        setChytrMsg({ kind: "err", text: msg });
      } else {
        const msg = "Chytr connection OK (correlation-coverage returned).";
        setOk(msg);
        setChytrMsg({ kind: "ok", text: msg });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setChytrMsg({ kind: "err", text: msg });
    } finally {
      setBusy(false);
    }
  }

  async function backfillChytr() {
    setBusy(true);
    setError(null);
    setOk(null);
    setChytrMsg(null);
    try {
      const res = await apiSend<{
        ok: boolean;
        error?: string;
        backfill?: { pushed?: number; batches?: number; done?: boolean };
      }>("/cockpit/api/integrations/chytr/backfill", "POST", {
        max_batches: 5,
        batch_size: 200,
      });
      if (!res.ok) {
        const msg = res.error || "Backfill failed";
        setError(msg);
        setChytrMsg({ kind: "err", text: msg });
      } else {
        const b = res.backfill;
        const msg =
          `Backfill batch: pushed ${b?.pushed ?? 0} across ${b?.batches ?? 0} pages` +
          (b?.done ? " — done." : " — run again until done.");
        setOk(msg);
        setChytrMsg({ kind: "ok", text: msg });
        await loadChytr();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setChytrMsg({ kind: "err", text: msg });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Integrations</h1>
          <p>
            Google, X, GitHub, Cursor Cloud API key, and chytr log drain. Secrets
            stored in Vault.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            void load();
            void loadChytr();
            void loadCursor();
          }}
        >
          Refresh
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <IntegrationCredentials />

      <section className="settings-card" data-testid="cursor-integration">
        <h2>Cursor Cloud</h2>
        <p className="settings-hint">
          User API key from{" "}
          <a
            href="https://cursor.com/dashboard/api"
            target="_blank"
            rel="noreferrer"
          >
            Cursor Dashboard → API Keys
          </a>
          . Used by in-app <code>cursor_cloud</code> agents (runs as you).
          {cursor?.has_api_key ? " · API key set" : " · API key missing"}
        </p>
        {cursor?.error ? (
          <div className="error">
            Status load failed (migration may not be applied yet): {cursor.error}
          </div>
        ) : null}
        <div className="form-field">
          <label htmlFor="cursor-api-key">
            API key
            {cursor?.has_api_key ? " — leave blank to keep" : ""}
          </label>
          <input
            id="cursor-api-key"
            type="password"
            value={cursorApiKey}
            onChange={(e) => setCursorApiKey(e.target.value)}
            placeholder={cursor?.has_api_key ? "••••••••" : "Paste key"}
            autoComplete="off"
          />
        </div>
        <div className="form-field">
          <label htmlFor="cursor-repo">Default repo URL</label>
          <input
            id="cursor-repo"
            value={cursorRepo}
            onChange={(e) => setCursorRepo(e.target.value)}
            placeholder="https://github.com/your-org/your-repo"
            autoComplete="off"
          />
        </div>
        <div className="form-field">
          <label htmlFor="cursor-model">Default model (optional)</label>
          <input
            id="cursor-model"
            value={cursorModel}
            onChange={(e) => setCursorModel(e.target.value)}
            placeholder="omit = Cursor user default"
            autoComplete="off"
          />
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void saveCursor()}
        >
          {busy ? "Saving…" : "Save Cursor key"}
        </button>
      </section>

      <section className="settings-card" data-testid="chytr-integration">
        <h2>Chytr log drain</h2>
        <p className="settings-hint">
          Repo hooks POST <code>/api/v1/ingest</code> on this Cockpit host
          (<code>COCKPIT_URL</code> = Cockpit origin, <code>COCKPIT_INGEST_PAT</code> =
          a per-runtime PAT with <code>agent_logs:write</code>). The old chytr drain
          below stays until T####### retires it. Paste chytr URL +{" "}
          <code>chk_</code> key + shared sync secret to keep the fallback read.
          Mirror rows: <strong>{chytr?.mirror_rows ?? "—"}</strong>
          {chytr?.has_api_key ? " · API key set" : " · API key missing"}
          {chytr?.has_sync_key ? " · sync key set" : " · sync key missing"}
          {chytr?.active ? " · active" : ""}
        </p>
        {chytr?.error ? (
          <div className="error">
            Status load failed (migration may not be applied yet): {chytr.error}
          </div>
        ) : null}
        <div className="form-field">
          <label htmlFor="chytr-url">Base URL</label>
          <input
            id="chytr-url"
            value={chytrUrl}
            onChange={(e) => setChytrUrl(e.target.value)}
            placeholder="https://app.chytr.ai"
            autoComplete="off"
          />
        </div>
        <div className="form-field">
          <label htmlFor="chytr-api-key">
            API key (<code>chk_…</code>
            {chytr?.has_api_key ? " — leave blank to keep" : ""})
          </label>
          <input
            id="chytr-api-key"
            type="password"
            value={chytrApiKey}
            onChange={(e) => setChytrApiKey(e.target.value)}
            placeholder={chytr?.has_api_key ? "••••••••" : "chk_…"}
            autoComplete="off"
          />
        </div>
        <div className="form-field">
          <label htmlFor="chytr-sync-key">
            Log sync key
            {chytr?.has_sync_key ? " — leave blank to keep" : ""}
          </label>
          <div className="settings-row">
            <input
              id="chytr-sync-key"
              type="password"
              value={chytrSyncKey}
              onChange={(e) => setChytrSyncKey(e.target.value)}
              placeholder={chytr?.has_sync_key ? "••••••••" : "shared secret"}
              autoComplete="off"
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setChytrSyncKey(randomSyncKey())}
            >
              Generate
            </button>
          </div>
        </div>
        <div
          className="settings-row"
          style={{ marginTop: "0.75rem", gap: "0.5rem", flexWrap: "wrap" }}
        >
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void saveChytr()}
          >
            Save chytr drain
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void testChytr()}
          >
            {busy ? "Testing…" : "Test connection"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void backfillChytr()}
          >
            {busy ? "Running…" : "Run backfill (5 pages)"}
          </button>
        </div>
        {chytrMsg ? (
          <div
            className={chytrMsg.kind === "ok" ? "flash-ok" : "error"}
            style={{ marginTop: "0.75rem" }}
            role="status"
            aria-live="polite"
          >
            {chytrMsg.text}
          </div>
        ) : null}
      </section>

      <section className="settings-card">
        <h2>Google</h2>
        <p className="settings-hint">Gmail · Calendar · Drive (read-only).</p>
        <div className="settings-row">
          <div className="form-field" style={{ flex: 1 }}>
            <label htmlFor="int-google-label">Label (optional)</label>
            <input
              id="int-google-label"
              value={googleLabel}
              onChange={(e) => setGoogleLabel(e.target.value)}
              placeholder="e.g. Work"
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void connect("google", googleLabel)}
          >
            Connect Google
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h2>GitHub</h2>
        <p className="settings-hint">
          Wiki edits from Cockpit (commit to <code>your-org/your-repo</code> on{" "}
          <code>main</code>). Requires <code>repo</code> scope.
        </p>
        <div className="settings-row">
          <div className="form-field" style={{ flex: 1 }}>
            <label htmlFor="int-github-label">Label (optional)</label>
            <input
              id="int-github-label"
              value={githubLabel}
              onChange={(e) => setGithubLabel(e.target.value)}
              placeholder="e.g. Personal"
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void connect("github", githubLabel)}
          >
            Connect GitHub
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h2>X</h2>
        <p className="settings-hint">Posting via marketing bridge. Needs app credentials on Edge.</p>
        <div className="settings-row">
          <div className="form-field" style={{ flex: 1 }}>
            <label htmlFor="int-x-label">Label (optional)</label>
            <input
              id="int-x-label"
              value={xLabel}
              onChange={(e) => setXLabel(e.target.value)}
              placeholder="e.g. Brand"
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void connect("x", xLabel)}
          >
            Connect X
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h2>Connected accounts</h2>
        {rows.length === 0 ? (
          <div className="empty">No connections yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Account</th>
                  <th>Label</th>
                  <th>Since</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>{c.provider}</td>
                    <td>{c.account_email || "—"}</td>
                    <td>{c.label || "—"}</td>
                    <td>
                      {c.created_at
                        ? new Date(c.created_at).toLocaleDateString()
                        : "—"}
                    </td>
                    <td className="td-actions">
                      <button
                        type="button"
                        className="btn btn-bad"
                        disabled={busy}
                        onClick={() => void revoke(c.id)}
                      >
                        Disconnect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
