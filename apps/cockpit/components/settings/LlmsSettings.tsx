"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { DataTable } from "@/components/ui/DataTable";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  FLOATING_MODEL_RE,
  INSTANCE_NAME_RE,
  isAnthropicProvider,
  LLM_ROLES,
  PROVIDER_KEY_RE,
  type LlmBinding,
  type LlmFlow,
  type LlmProvider,
  type LlmRole,
} from "@/lib/llms";

const PROVIDER_COLUMNS = [
  { key: "key", label: "Provider" },
  { key: "url", label: "Endpoint" },
  { key: "vault", label: "Token" },
  { key: "status", label: "Status" },
  { key: "actions", label: "" },
];

const BINDING_COLUMNS = [
  { key: "name", label: "Instance" },
  { key: "flow", label: "Flow" },
  { key: "role", label: "Role" },
  { key: "provider", label: "Provider" },
  { key: "model", label: "Pinned model" },
  { key: "status", label: "Status" },
  { key: "actions", label: "" },
];

function short(value: string, max = 42): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function LlmsSettings() {
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [bindings, setBindings] = useState<LlmBinding[]>([]);
  const [flows, setFlows] = useState<LlmFlow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [providerKey, setProviderKey] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [providerEnabled, setProviderEnabled] = useState(false);
  const [token, setToken] = useState("");
  const [editingProvider, setEditingProvider] = useState<string | null>(null);

  const [instanceName, setInstanceName] = useState("");
  const [flowKey, setFlowKey] = useState("");
  const [role, setRole] = useState<LlmRole>("primary");
  const [bindingProvider, setBindingProvider] = useState("");
  const [modelId, setModelId] = useState("");
  const [paramsText, setParamsText] = useState("{}");
  const [bindingEnabled, setBindingEnabled] = useState(false);
  const [editingBinding, setEditingBinding] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [prov, bind] = await Promise.all([
        apiGet<{ providers: LlmProvider[] }>("/cockpit/api/llms/providers"),
        apiGet<{ bindings: LlmBinding[]; flows: LlmFlow[] }>(
          "/cockpit/api/llms/bindings",
        ),
      ]);
      setProviders(prov.providers || []);
      setBindings(bind.bindings || []);
      setFlows(bind.flows || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetProviderForm() {
    setEditingProvider(null);
    setProviderKey("");
    setEndpointUrl("");
    setProviderEnabled(false);
    setToken("");
  }

  function resetBindingForm() {
    setEditingBinding(null);
    setInstanceName("");
    setFlowKey(flows[0]?.flow_key || "");
    setRole("primary");
    setBindingProvider(providers[0]?.provider_key || "");
    setModelId("");
    setParamsText("{}");
    setBindingEnabled(false);
  }

  function onEditProvider(row: LlmProvider) {
    setEditingProvider(row.provider_key);
    setProviderKey(row.provider_key);
    setEndpointUrl(row.endpoint_url);
    setProviderEnabled(row.enabled);
    setToken("");
    setError(null);
    setOk(null);
  }

  function onEditBinding(row: LlmBinding) {
    setEditingBinding(row.id);
    setInstanceName(row.instance_name);
    setFlowKey(row.flow_key);
    setRole(row.role);
    setBindingProvider(row.provider_key);
    setModelId(row.model_id);
    setParamsText(JSON.stringify(row.params ?? {}, null, 2));
    setBindingEnabled(row.enabled);
    setError(null);
    setOk(null);
  }

  async function onSaveProvider() {
    const key = providerKey.trim();
    const url = endpointUrl.trim();
    // T#######: the Anthropic key lives in Settings > Integrations; no token box here.
    const sendToken = isAnthropicProvider(key) ? "" : token.trim();
    if (!PROVIDER_KEY_RE.test(key)) {
      setError("Provider key must be lowercase (letters, digits, _ or -).");
      return;
    }
    if (!url.startsWith("https://")) {
      setError("Endpoint must start with https://");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (editingProvider) {
        await apiSend(`/cockpit/api/llms/providers/${encodeURIComponent(editingProvider)}`, "PATCH", {
          endpointUrl: url,
          enabled: providerEnabled,
          ...(sendToken ? { token: sendToken } : {}),
        });
        setOk(
          sendToken
            ? `Updated ${key}. Token rotated in Vault.`
            : isAnthropicProvider(key)
              ? `Updated ${key}. Its key is managed in Settings > Integrations.`
              : `Updated ${key}. Token unchanged.`,
        );
      } else {
        await apiSend("/cockpit/api/llms/providers", "POST", {
          providerKey: key,
          endpointUrl: url,
          enabled: providerEnabled,
          ...(sendToken ? { token: sendToken } : {}),
        });
        setOk(
          sendToken
            ? `Saved ${key}. Token stored in Vault.`
            : isAnthropicProvider(key)
              ? `Saved ${key}. Its key is managed in Settings > Integrations.`
              : `Saved ${key}. No token yet.`,
        );
      }
      resetProviderForm();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onToggleProvider(row: LlmProvider) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (row.enabled) {
        await apiSend(
          `/cockpit/api/llms/providers/${encodeURIComponent(row.provider_key)}/disable`,
          "POST",
        );
        setOk(`Disabled ${row.provider_key}. Vault token kept.`);
      } else {
        await apiSend(
          `/cockpit/api/llms/providers/${encodeURIComponent(row.provider_key)}`,
          "PATCH",
          { enabled: true },
        );
        setOk(`Enabled ${row.provider_key}.`);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveBinding() {
    const name = instanceName.trim();
    const model = modelId.trim();
    if (!INSTANCE_NAME_RE.test(name)) {
      setError("Instance name must be lowercase letters, digits, and hyphens.");
      return;
    }
    if (!flowKey) {
      setError("Pick a flow.");
      return;
    }
    if (!bindingProvider) {
      setError("Pick a provider.");
      return;
    }
    if (!model || FLOATING_MODEL_RE.test(model)) {
      setError("Pinned model id required. Floating aliases such as latest are rejected.");
      return;
    }
    let params: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(paramsText || "{}") as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setError("Params must be a JSON object.");
        return;
      }
      params = parsed as Record<string, unknown>;
    } catch {
      setError("Params must be a JSON object.");
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (editingBinding) {
        await apiSend(`/cockpit/api/llms/bindings/${editingBinding}`, "PATCH", {
          instanceName: name,
          flowKey,
          role,
          providerKey: bindingProvider,
          modelId: model,
          params,
          enabled: bindingEnabled,
        });
        setOk(`Updated instance ${name}.`);
      } else {
        await apiSend("/cockpit/api/llms/bindings", "POST", {
          instanceName: name,
          flowKey,
          role,
          providerKey: bindingProvider,
          modelId: model,
          params,
          enabled: bindingEnabled,
        });
        setOk(`Saved instance ${name}.`);
      }
      resetBindingForm();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onToggleBinding(row: LlmBinding) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      if (row.enabled) {
        await apiSend(`/cockpit/api/llms/bindings/${row.id}/disable`, "POST");
        setOk(`Disabled ${row.instance_name}.`);
      } else {
        await apiSend(`/cockpit/api/llms/bindings/${row.id}`, "PATCH", { enabled: true });
        setOk(`Enabled ${row.instance_name}.`);
      }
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
          <h1>LLMs</h1>
          <p>
            Named LLM instances — provider, pinned model id, Vault-backed API
            token, enabled flag, owner. Parallel to{" "}
            <code className="mono">ops.agent_runtimes</code>, but resolved by
            edge hops and the classification engine rather than full
            Cursor/Claude sessions.
          </p>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <section className="settings-card">
        <h2>{editingProvider ? "Edit provider" : "Create provider"}</h2>
        <p className="settings-hint">
          This app stores the endpoint and writes the token into Vault. It never
          calls the provider and never reads the secret back. Leave the token
          blank on edit to keep the stored one. Uncheck Enabled for the kill
          switch. Provider API tokens are not agent MCP tokens. The Anthropic key is
          not stored here: it lives in{" "}
          <Link href="/settings/integrations">Settings &gt; Integrations</Link>.
        </p>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="llm-provider-key">Provider key</label>
            <input
              id="llm-provider-key"
              value={providerKey}
              disabled={Boolean(editingProvider)}
              onChange={(e) => setProviderKey(e.target.value)}
              placeholder="anthropic"
              autoComplete="off"
            />
          </div>
          <div className="form-field">
            <label htmlFor="llm-endpoint">Endpoint URL</label>
            <input
              id="llm-endpoint"
              type="url"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
            />
          </div>
          {isAnthropicProvider(providerKey) ? (
            <div className="form-field settings-span-2" data-testid="llm-anthropic-key-link">
              <span className="settings-hint">
                The Anthropic API key is set in{" "}
                <Link href="/settings/integrations">Settings &gt; Integrations</Link>, where it is
                tested before it is stored. Every Cockpit feature reads it from there. This page
                manages only the provider&apos;s enabled state, bindings and models.
              </span>
            </div>
          ) : (
            <div className="form-field settings-span-2">
              <label htmlFor="llm-token">API token</label>
              <input
                id="llm-token"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  editingProvider
                    ? "Leave blank to keep the stored token"
                    : "Optional — stored in Vault, never shown again"
                }
              />
            </div>
          )}
          <div className="form-field">
            <label htmlFor="llm-provider-enabled">
              <input
                id="llm-provider-enabled"
                type="checkbox"
                checked={providerEnabled}
                onChange={(e) => setProviderEnabled(e.target.checked)}
              />{" "}
              Enabled
            </label>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void onSaveProvider()}
        >
          {busy ? "Saving…" : editingProvider ? "Save provider" : "Create provider"}
        </button>
        {editingProvider ? (
          <button type="button" className="btn" disabled={busy} onClick={resetProviderForm}>
            Cancel
          </button>
        ) : null}
      </section>

      <section className="settings-card">
        <h2>Providers</h2>
        <DataTable columns={PROVIDER_COLUMNS} empty="No providers yet.">
          {providers.length === 0
            ? undefined
            : providers.map((row) => (
                <tr key={row.provider_key}>
                  <td className="mono">{row.provider_key}</td>
                  <td className="mono" title={row.endpoint_url}>
                    {short(row.endpoint_url)}
                  </td>
                  <td>
                    {isAnthropicProvider(row.provider_key) ? (
                      <Link href="/settings/integrations">Settings &gt; Integrations</Link>
                    ) : row.has_vault ? (
                      "set"
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <span className={`chip ${row.enabled ? "chip-ok" : "chip-off"}`}>
                      {row.enabled ? "enabled" : "disabled"}
                    </span>
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel={row.enabled ? "Disable" : "Enable"}
                      onPrimary={() => {
                        if (!busy) void onToggleProvider(row);
                      }}
                      more={[{ label: "Edit", onClick: () => onEditProvider(row) }]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>

      <section className="settings-card">
        <h2>{editingBinding ? "Edit instance" : "Create instance"}</h2>
        <p className="settings-hint">
          One binding per flow and role. Swap the pinned model id on the
          existing row. Floating aliases such as latest are rejected.
        </p>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="llm-instance">Instance name</label>
            <input
              id="llm-instance"
              value={instanceName}
              onChange={(e) => setInstanceName(e.target.value)}
              placeholder="claude-sonnet-classify-activity"
              autoComplete="off"
            />
          </div>
          <div className="form-field">
            <label htmlFor="llm-flow">Flow</label>
            <select
              id="llm-flow"
              value={flowKey}
              onChange={(e) => setFlowKey(e.target.value)}
            >
              <option value="">Select a flow</option>
              {flows.map((f) => (
                <option key={f.flow_key} value={f.flow_key}>
                  {f.flow_key}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="llm-role">Role</label>
            <select
              id="llm-role"
              value={role}
              onChange={(e) => setRole(e.target.value as LlmRole)}
            >
              {LLM_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="llm-bind-provider">Provider</label>
            <select
              id="llm-bind-provider"
              value={bindingProvider}
              onChange={(e) => setBindingProvider(e.target.value)}
            >
              <option value="">Select a provider</option>
              {providers.map((p) => (
                <option key={p.provider_key} value={p.provider_key}>
                  {p.provider_key}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field settings-span-2">
            <label htmlFor="llm-model">Pinned model id</label>
            <input
              id="llm-model"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder="claude-sonnet-5"
              autoComplete="off"
            />
          </div>
          <div className="form-field settings-span-2">
            <label htmlFor="llm-params">Params (JSON object)</label>
            <textarea
              id="llm-params"
              className="mono"
              rows={3}
              value={paramsText}
              onChange={(e) => setParamsText(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="llm-binding-enabled">
              <input
                id="llm-binding-enabled"
                type="checkbox"
                checked={bindingEnabled}
                onChange={(e) => setBindingEnabled(e.target.checked)}
              />{" "}
              Enabled
            </label>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void onSaveBinding()}
        >
          {busy ? "Saving…" : editingBinding ? "Save instance" : "Save instance"}
        </button>
        {editingBinding ? (
          <button type="button" className="btn" disabled={busy} onClick={resetBindingForm}>
            Cancel
          </button>
        ) : null}
      </section>

      <section className="settings-card">
        <h2>Named instances</h2>
        <DataTable columns={BINDING_COLUMNS} empty="No instances yet.">
          {bindings.length === 0
            ? undefined
            : bindings.map((row) => (
                <tr key={row.id}>
                  <td className="mono">{row.instance_name}</td>
                  <td className="mono">{row.flow_key}</td>
                  <td className="mono">{row.role}</td>
                  <td className="mono">{row.provider_key}</td>
                  <td className="mono">{row.model_id}</td>
                  <td>
                    <span className={`chip ${row.enabled ? "chip-ok" : "chip-off"}`}>
                      {row.enabled ? "enabled" : "disabled"}
                    </span>
                  </td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel={row.enabled ? "Disable" : "Enable"}
                      onPrimary={() => {
                        if (!busy) void onToggleBinding(row);
                      }}
                      more={[{ label: "Edit", onClick: () => onEditBinding(row) }]}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>
    </>
  );
}
