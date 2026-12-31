"use client";

import { useCallback, useEffect, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { AgentWakesPanel } from "@/components/settings/AgentWakesPanel";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  AGENT_RUNTIME_OPTIONS as RUNTIME_OPTIONS,
  type AgentRuntime,
  type AgentRuntimeKind,
} from "@/lib/cbmain";

const CURSOR_CLOUD_SENTINEL = "cursor-cloud://dispatch";

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "runtime", label: "Runtime" },
  { key: "url", label: "URL" },
  { key: "token", label: "Token" },
  { key: "status", label: "Status" },
  { key: "actions", label: "" },
];

export function AgentsSettings() {
  const drawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<AgentRuntime[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("");
  const [runtime, setRuntime] = useState<AgentRuntimeKind>("cursor_automation");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [token, setToken] = useState("");
  // Non-null = editing that row by id (rename-safe PATCH); null = creating.
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ runtimes: AgentRuntime[] }>(
        "/cockpit/api/runtimes?all=1",
      );
      setRows(res.runtimes || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setRuntime("cursor_automation");
    setEndpointUrl("");
    setToken("");
  }

  function onEdit(row: AgentRuntime) {
    setEditingId(row.id);
    setName(row.name);
    setRuntime(row.runtime as AgentRuntimeKind);
    setEndpointUrl(row.endpoint_url || "");
    setToken("");
    setError(null);
    setOk(null);
  }

  async function onSave() {
    const isCloud = runtime === "cursor_cloud";
    const url = isCloud
      ? CURSOR_CLOUD_SENTINEL
      : endpointUrl.trim();
    // Cursor Cloud: API key lives in Integrations — no Agents-tab token.
    if (!name.trim() || !url) {
      setError("Name required");
      return;
    }
    // Non-cloud create still requires token; edit may omit (Vault keep).
    if (!isCloud && (!editingId && !token.trim())) {
      setError("Name, URL, and token required");
      return;
    }
    if (!isCloud && editingId && !endpointUrl.trim()) {
      setError("Name and URL required");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (editingId) {
        await apiSend(`/cockpit/api/runtimes/${editingId}`, "PATCH", {
          name: name.trim(),
          runtime,
          endpointUrl: url,
          ...(!isCloud && token.trim() ? { token: token.trim() } : {}),
        });
        setOk(
          isCloud
            ? `Updated Cursor Cloud runtime “${name.trim()}”. Key stays under Integrations.`
            : `Updated runtime “${name.trim()}”${
              token.trim() ? " — token rotated in Vault." : " — token unchanged."
            }`,
        );
      } else {
        await apiSend("/cockpit/api/runtimes", "POST", {
          name: name.trim(),
          runtime,
          endpointUrl: url,
          token: isCloud ? "" : token.trim(),
        });
        setOk(
          isCloud
            ? `Saved Cursor Cloud runtime “${name.trim()}”. Add your API key under Integrations.`
            : `Saved runtime “${name.trim()}” — token stored in Vault.`,
        );
      }
      resetForm();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDisable(id: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/runtimes/${id}/disable`, "POST");
      setOk("Runtime disabled");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function openRuntime(id: string) {
    drawer?.openEntity("agent_runtimes", id);
  }

  async function onEnable(id: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/runtimes/${id}`, "PATCH", { enabled: true });
      setOk("Runtime enabled");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Agent runtimes</h1>
          <p>
            Webhook URL + token for Cursor Automation / Claude CCR / Grok Bots (Vault).
            Cursor Cloud runtimes use the Integrations API key — no webhook token.
          </p>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <AgentWakesPanel />

      <section className="settings-card">
        <h2>{editingId ? "Edit runtime" : "Create runtime"}</h2>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="agt-name">Name</label>
            <input
              id="agt-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. cursor-marketing"
            />
          </div>
          <div className="form-field">
            <label htmlFor="agt-runtime">Runtime</label>
            <select
              id="agt-runtime"
              value={runtime}
              onChange={(e) => {
                const next = e.target.value as AgentRuntimeKind;
                setRuntime(next);
                if (next === "cursor_cloud") {
                  setEndpointUrl(CURSOR_CLOUD_SENTINEL);
                  setToken("");
                }
              }}
            >
              {RUNTIME_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {runtime === "cursor_cloud" ? (
            <div className="form-field settings-span-2">
              <p className="settings-hint">
                In-app Cursor Cloud. Endpoint is fixed (
                <code>{CURSOR_CLOUD_SENTINEL}</code>). Save your user API key under{" "}
                <a href="/settings/integrations">Integrations</a> — not here.
              </p>
            </div>
          ) : (
            <>
              {runtime === "grok_bot" ? (
                <div className="form-field settings-span-2">
                  <p className="settings-hint">
                    Grok Bot routine webhook — same Cursor Automation endpoint
                    (<code>https://api2.cursor.sh/automations/webhook/…</code>).
                    Paste the URL + token from the Bot routine trigger.
                  </p>
                </div>
              ) : null}
              <div className="form-field settings-span-2">
                <label htmlFor="agt-url">Endpoint URL</label>
                <input
                  id="agt-url"
                  type="url"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder={
                    runtime === "grok_bot"
                      ? "https://api2.cursor.sh/automations/webhook/…"
                      : "https://…"
                  }
                />
              </div>
              <div className="form-field settings-span-2">
                <label htmlFor="agt-token">Bearer token</label>
                <input
                  id="agt-token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={
                    editingId
                      ? "Leave blank to keep the stored token"
                      : "Paste once — stored in Vault"
                  }
                />
              </div>
            </>
          )}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void onSave()}
        >
          {busy ? "Saving…" : editingId ? "Save changes" : "Save runtime"}
        </button>
        {editingId ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={resetForm}
          >
            Cancel
          </button>
        ) : null}
      </section>

      <section className="settings-card">
        <h2>Saved runtimes</h2>
        <DataTable columns={COLUMNS} empty="No runtimes yet.">
          {rows.length === 0
            ? undefined
            : rows.map((r) => {
                const url = r.endpoint_url || "—";
                const urlShort =
                  url.length > 40 ? `${url.slice(0, 37)}…` : url;
                return (
                  <tr
                    key={r.id}
                    className="row-clickable"
                    onClick={() => openRuntime(r.id)}
                  >
                    <td>
                      <NameButton onOpen={() => openRuntime(r.id)}>
                        {r.name}
                      </NameButton>
                    </td>
                    <td className="mono">{r.runtime}</td>
                    <td title={url} className="mono">
                      {urlShort}
                    </td>
                    <td>{r.has_token ? "set" : "—"}</td>
                    <td>
                      <span
                        className={`chip ${r.enabled ? "chip-ok" : "chip-off"}`}
                      >
                        {r.enabled ? "enabled" : "disabled"}
                      </span>
                    </td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel={r.enabled ? "Disable" : "Enable"}
                        onPrimary={() => {
                          if (busy) return;
                          if (r.enabled) void onDisable(r.id);
                          else void onEnable(r.id);
                        }}
                        more={[
                          { label: "Edit", onClick: () => onEdit(r) },
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
      </section>
    </>
  );
}
