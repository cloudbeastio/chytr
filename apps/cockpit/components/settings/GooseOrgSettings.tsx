"use client";

import { gooseApiPath } from "@/lib/goose/client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiSend } from "@/lib/api/client";

// Settings → Goose, organization section (T#######, design §4.1 "Settings",
// §5.3 `goose/settings/org`). Admin-only: GooseSettings renders this for admins
// and the PATCH route runs requireAdmin(), so a member gets a 403 either way.
// The row is public.goose_settings_org; the model is the `goose-main` binding,
// sent as model_id only when it changed (providers stay in Settings → LLMs).

export type GooseOrgRow = {
  instructions: string;
  tools: Record<string, boolean>;
  limits: Record<string, number>;
  retention_days: number;
  voice: string | null;
  quick_prompts: Record<string, string[]>;
};

const LIMIT_FIELDS: Array<{ key: string; label: string; min: number }> = [
  { key: "max_concurrent_threads", label: "Max concurrent threads per person", min: 1 },
  { key: "max_run_seconds", label: "Max run time (seconds)", min: 30 },
  { key: "tokens_per_thread", label: "Token budget per thread", min: 1000 },
  { key: "tokens_per_day", label: "Token budget per person per day", min: 1000 },
  { key: "stall_minutes", label: "Watchdog stall timeout (minutes)", min: 1 },
  { key: "voice_seconds_per_day", label: "Live voice seconds per person per day", min: 0 },
];

const PROMPT_FIELDS: Array<{ key: string; label: string }> = [
  { key: "page", label: "Page bar" },
  { key: "drawer", label: "Record drawer" },
  { key: "approval", label: "Approval cards" },
  { key: "task", label: "Task cards" },
];

function lines(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

type OrgForm = {
  instructions: string;
  createTask: boolean;
  show: boolean;
  limits: Record<string, string>;
  retentionDays: string;
  voice: string;
  quickPrompts: Record<string, string>;
};

function toForm(org: GooseOrgRow): OrgForm {
  const limits: Record<string, string> = {};
  for (const f of LIMIT_FIELDS) {
    const v = org.limits?.[f.key];
    limits[f.key] = v != null ? String(v) : "";
  }
  const quickPrompts: Record<string, string> = {};
  for (const f of PROMPT_FIELDS) {
    quickPrompts[f.key] = (org.quick_prompts?.[f.key] ?? []).join("\n");
  }
  return {
    instructions: org.instructions ?? "",
    createTask: org.tools?.create_task !== false,
    show: org.tools?.show !== false,
    limits,
    retentionDays: String(org.retention_days ?? 90),
    voice: org.voice ?? "",
    quickPrompts,
  };
}

export function GooseOrgSettings({
  org,
  onSaved,
}: {
  org: GooseOrgRow;
  onSaved: (org: GooseOrgRow) => void;
}) {
  // The form is filled once from `org`; after a save it is re-filled from what
  // the server stored (applyForm), not through an effect.
  const [initial] = useState(() => toForm(org));
  const [instructions, setInstructions] = useState(initial.instructions);
  const [createTask, setCreateTask] = useState(initial.createTask);
  const [show, setShow] = useState(initial.show);
  const [limits, setLimits] = useState<Record<string, string>>(initial.limits);
  const [retentionDays, setRetentionDays] = useState(initial.retentionDays);
  const [voice, setVoice] = useState(initial.voice);
  const [quickPrompts, setQuickPrompts] = useState<Record<string, string>>(
    initial.quickPrompts,
  );
  const [modelId, setModelId] = useState("");
  const [currentModel, setCurrentModel] = useState("");
  const [provider, setProvider] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function applyForm(o: GooseOrgRow) {
    const f = toForm(o);
    setInstructions(f.instructions);
    setCreateTask(f.createTask);
    setShow(f.show);
    setLimits(f.limits);
    setRetentionDays(f.retentionDays);
    setVoice(f.voice);
    setQuickPrompts(f.quickPrompts);
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{
          bindings: {
            id: string;
            instance_name: string;
            provider_key: string;
            model_id: string;
          }[];
        }>("/cockpit/api/llms/bindings");
        if (cancelled) return;
        const binding = (res.bindings ?? []).find((b) => b.instance_name === "goose-main");
        if (binding) {
          setCurrentModel(binding.model_id);
          setProvider(binding.provider_key);
          setModelId(binding.model_id);
        }
      } catch {
        // leave empty, no error banner
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    const parsedLimits: Record<string, number> = {};
    for (const f of LIMIT_FIELDS) {
      const raw = (limits[f.key] ?? "").trim();
      const n = Number(raw);
      if (!raw || !Number.isInteger(n) || n < f.min) {
        setOk(null);
        setError(`${f.label} must be a whole number of at least ${f.min}.`);
        return;
      }
      parsedLimits[f.key] = n;
    }

    const retention = Number(retentionDays);
    if (!retentionDays.trim() || !Number.isInteger(retention) || retention < 7 || retention > 3650) {
      setOk(null);
      setError("Transcript retention must be between 7 and 3650 days.");
      return;
    }

    const next: GooseOrgRow = {
      instructions,
      tools: { ...org.tools, create_task: createTask, show },
      limits: { ...org.limits, ...parsedLimits },
      retention_days: retention,
      voice: voice.trim() || null,
      quick_prompts: {
        ...org.quick_prompts,
        page: lines(quickPrompts.page),
        drawer: lines(quickPrompts.drawer),
        approval: lines(quickPrompts.approval),
        task: lines(quickPrompts.task),
      },
    };

    const modelToSend = modelId.trim();
    const sendModel = modelToSend.length > 0 && modelToSend !== currentModel;
    const body = {
      ...next,
      ...(sendModel ? { model_id: modelToSend } : {}),
    };

    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{ org?: GooseOrgRow }>(
        gooseApiPath("settings/org"),
        "PATCH",
        body,
      );
      if (sendModel) {
        setCurrentModel(modelToSend);
      }
      const stored = res.org ?? next;
      applyForm(stored);
      onSaved(stored);
      setOk("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="settings-card">
        <h2>Model</h2>
        <p className="settings-hint">
          The model Goose answers with{provider ? ` (provider: ${provider})` : ""}.
          Providers and keys are managed in{" "}
          <Link href="/settings/llms">Settings → LLMs</Link>.
        </p>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="goose-org-model">Model ID</label>
            <input
              id="goose-org-model"
              type="text"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
            />
          </div>
        </div>
      </section>

      <section className="settings-card">
        <h2>Standing instructions</h2>
        <p className="settings-hint">
          Tone and rules Goose follows in every answer.
        </p>
        <div className="settings-grid">
          <div className="form-field settings-span-2">
            <label htmlFor="goose-org-instructions">Instructions</label>
            <textarea
              id="goose-org-instructions"
              rows={6}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </div>
        </div>
      </section>

      <section className="settings-card">
        <h2>Tools</h2>
        <div style={{ display: "grid", gap: "0.5rem" }}>
          <label>
            <input
              type="checkbox"
              id="goose-org-create-task"
              checked={createTask}
              onChange={(e) => setCreateTask(e.target.checked)}
            />{" "}
            Task proposals (Goose can propose a task for you to create)
          </label>
          <label>
            <input
              type="checkbox"
              id="goose-org-show"
              checked={show}
              onChange={(e) => setShow(e.target.checked)}
            />{" "}
            Show (Goose can open a filtered list)
          </label>
        </div>
      </section>

      <section className="settings-card">
        <h2>Thread limits</h2>
        <div className="settings-grid">
          {LIMIT_FIELDS.map((f) => (
            <div className="form-field" key={f.key}>
              <label htmlFor={`goose-org-limit-${f.key}`}>{f.label}</label>
              <input
                id={`goose-org-limit-${f.key}`}
                type="number"
                min={f.min}
                value={limits[f.key] ?? ""}
                onChange={(e) =>
                  setLimits((prev) => ({ ...prev, [f.key]: e.target.value }))
                }
              />
            </div>
          ))}
        </div>
      </section>

      <section className="settings-card">
        <h2>Transcripts and voice</h2>
        <div className="settings-grid">
          <div className="form-field">
            <label htmlFor="goose-org-retention">
              Transcript retention (days)
            </label>
            <input
              id="goose-org-retention"
              type="number"
              min={7}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="goose-org-voice">Live voice</label>
            <input
              id="goose-org-voice"
              type="text"
              value={voice}
              placeholder="Default voice"
              onChange={(e) => setVoice(e.target.value)}
            />
          </div>
        </div>
      </section>

      <section className="settings-card">
        <h2>Default quick prompts</h2>
        <p className="settings-hint">One prompt per line.</p>
        <div className="settings-grid">
          {PROMPT_FIELDS.map((f) => (
            <div className="form-field" key={f.key}>
              <label htmlFor={`goose-org-prompts-${f.key}`}>{f.label}</label>
              <textarea
                id={`goose-org-prompts-${f.key}`}
                rows={4}
                value={quickPrompts[f.key] ?? ""}
                onChange={(e) =>
                  setQuickPrompts((prev) => ({
                    ...prev,
                    [f.key]: e.target.value,
                  }))
                }
              />
            </div>
          ))}
        </div>
      </section>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      <div className="settings-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}
