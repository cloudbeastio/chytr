"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";

type Slot = {
  integration_key: string;
  slot: string;
  label: string;
  group_key: string;
  env_name: string | null;
  is_secret: boolean;
  multiline: boolean;
  generatable: boolean;
  is_set: boolean;
  source: string | null;
  last4: string | null;
  config_value: string | null;
};

const GROUP_LABELS: Record<string, string> = {
  ai_llm: "AI / LLM",
  research: "Research",
  docs_knowledge: "Docs & knowledge",
  email_calendar: "Email & calendar",
  dev_infra: "Dev & infra",
  platform: "Platform",
  social: "Social",
  marketing: "Marketing & newsletter",
  observability: "Observability",
  agent_runtime: "Agent runtime",
};

const ANTHROPIC_SLOT_ID = "anthropic.api_key";

export function IntegrationCredentials() {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [generated, setGenerated] = useState<{ id: string; value: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiGet<{ slots: Slot[] }>("/cockpit/api/integrations/credentials");
      setSlots(r.slots ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, Slot[]>();
    for (const s of slots) m.set(s.group_key, [...(m.get(s.group_key) ?? []), s]);
    return [...m.entries()];
  }, [slots]);

  async function act(
    s: Slot,
    action: "set" | "clear" | "generate",
  ) {
    const id = `${s.integration_key}.${s.slot}`;
    setBusy(id);
    setError(null);
    setOkMsg(null);
    try {
      const r = await apiSend<{ value?: string; message?: string }>(
        "/cockpit/api/integrations/credentials",
        "POST",
        {
          action,
          integration_key: s.integration_key,
          slot: s.slot,
          value: action === "set" ? drafts[id] : undefined,
        },
      );
      setDrafts((d) => ({ ...d, [id]: "" }));
      setGenerated(action === "generate" && r.value ? { id, value: r.value } : null);
      setOkMsg(r.message ?? null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="settings-card" data-testid="integration-credentials">
      <h2>Credentials</h2>
      <p className="settings-hint">
        Write-only. Saved values are stored in Vault and never shown again. A
        slot left unset falls back to the legacy store or environment variable,
        except the Anthropic key, which has no fallback.
      </p>
      {error ? <div className="error">{error}</div> : null}
      {okMsg ? <div className="flash-ok">{okMsg}</div> : null}
      {groups.map(([group, rows]) => (
        <div key={group} style={{ marginTop: 16 }}>
          <h3>{GROUP_LABELS[group] ?? group}</h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Credential</th>
                  <th>Status</th>
                  <th>New value</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const id = `${s.integration_key}.${s.slot}`;
                  const draft = drafts[id] ?? "";
                  const disabled = busy === id;
                  const setDraft = (v: string) => setDrafts((d) => ({ ...d, [id]: v }));
                  return (
                    <tr key={id}>
                      <td>
                        {s.label}
                        {s.env_name ? (
                          <div className="settings-hint">env fallback: {s.env_name}</div>
                        ) : null}
                        {id === ANTHROPIC_SLOT_ID ? (
                          <div className="settings-hint" data-testid="anthropic-key-hint">
                            The one Anthropic key for every Cockpit feature. Tested against
                            Anthropic before it is saved; a rejected key is not stored and the
                            current key stays. No environment fallback.
                          </div>
                        ) : null}
                      </td>
                      <td>
                        {s.is_set
                          ? `set${s.last4 ? ` ····${s.last4}` : ""}${s.source === "workspace" ? "" : " (legacy/env)"}`
                          : "not set"}
                        {!s.is_secret && s.config_value ? (
                          <div className="settings-hint">{s.config_value}</div>
                        ) : null}
                        {generated?.id === id ? (
                          <div className="flash-ok">
                            Copy now, shown once: <code>{generated.value}</code>
                          </div>
                        ) : null}
                      </td>
                      <td>
                        {s.multiline ? (
                          <textarea
                            rows={3}
                            value={draft}
                            autoComplete="off"
                            onChange={(e) => setDraft(e.target.value)}
                          />
                        ) : (
                          <input
                            type={s.is_secret ? "password" : "text"}
                            value={draft}
                            autoComplete="off"
                            onChange={(e) => setDraft(e.target.value)}
                          />
                        )}
                      </td>
                      <td className="td-actions">
                        <button
                          type="button"
                          className="btn"
                          disabled={disabled || !draft.trim()}
                          onClick={() => void act(s, "set")}
                        >
                          Save
                        </button>
                        {s.generatable ? (
                          <button
                            type="button"
                            className="btn"
                            disabled={disabled}
                            onClick={() => void act(s, "generate")}
                          >
                            Generate
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-bad"
                          disabled={disabled || s.source !== "workspace"}
                          onClick={() => void act(s, "clear")}
                        >
                          Clear
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}
