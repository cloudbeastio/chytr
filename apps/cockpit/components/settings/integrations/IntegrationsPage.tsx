"use client";

/**
 * T####### — Cockpit Integrations page (All / Active / Inactive).
 *
 * One row per provider; add, set up and manage happen inline on that row.
 * Reads the four existing admin GET routes and writes through the existing
 * admin POST routes — no new API surface. Secrets are write-only: inputs are
 * cleared after save, and the only value ever rendered is the one-time reveal
 * from Generate.
 */

import "@/app/integrations-v2.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  GROUPS,
  OAUTH_SIGNING,
  PROVIDERS,
  TAB_NAMES,
  connectErrorText,
  connectionLabel,
  fieldStatusLine,
  googleSyncLines,
  isAnthropicKey,
  matchesQuery,
  matchesTab,
  providerState,
  purposeLine,
  randomSyncKey,
  xPostLines,
  type ChytrStatus,
  type Connection,
  type CursorStatus,
  type FieldDef,
  type FieldState,
  type GoogleSyncStatus,
  type IntegrationData,
  type ProviderDef,
  type ProviderState,
  type SlotStatus,
  type Tab,
  type XPostsStatus,
} from "@/lib/integrations/providerCatalog";

type Mode = "add" | "manage" | "setup";
type Notice = { kind: "ok" | "err"; text: string } | null;

const EMPTY: IntegrationData = { slots: [], connections: [], google: null, xPosts: null, redirectUri: null, cursor: null, chytr: null };

const SEARCH_PLACEHOLDER = [
  "Find an integration to add or manage",
  "Find an active integration",
  "Find an integration to add",
];
const SEARCH_HINT = ["All services", "Connected or configured", "Available to set up"];

function fkey(f: FieldDef): string {
  const s = f.source;
  return s.kind === "slot" ? `slot:${s.key}.${s.slot}` : `${s.kind}:${s.field}`;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function TabIcon({ i }: { i: number }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
      {i === 0 ? (
        <>
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </>
      ) : i === 1 ? (
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="m8.5 12 2.5 2.5 4.5-5" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v8M8 12h8" />
        </>
      )}
    </svg>
  );
}

export function IntegrationsPage() {
  const search = useSearchParams();
  const [data, setData] = useState<IntegrationData>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [tab, setTab] = useState<Tab>(0);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<{ id: string; mode: Mode } | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [label, setLabel] = useState("");
  const [xLimit, setXLimit] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Connection | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [revealed, setRevealed] = useState<{ key: string; value: string } | null>(null);
  const [panelMsg, setPanelMsg] = useState<Notice>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<IntegrationData> => {
    const errors: string[] = [];
    const [conn, cred, cur, chy] = await Promise.all([
      apiGet<{ connections: Connection[]; google?: GoogleSyncStatus | null; x_posts?: XPostsStatus | null; redirect_uri?: string | null }>("/cockpit/api/integrations").catch((e) => {
        errors.push(`Accounts: ${errText(e)}`);
        return null;
      }),
      apiGet<{ slots: SlotStatus[] }>("/cockpit/api/integrations/credentials").catch((e) => {
        errors.push(`Credentials: ${errText(e)}`);
        return null;
      }),
      apiGet<CursorStatus>("/cockpit/api/integrations/cursor").catch((e) => {
        errors.push(`Cursor: ${errText(e)}`);
        return null;
      }),
      apiGet<ChytrStatus>("/cockpit/api/integrations/chytr").catch((e) => {
        errors.push(`Chytr: ${errText(e)}`);
        return null;
      }),
    ]);
    if (cred && !cred.slots?.length) {
      errors.push(
        "Credentials: this install's key-slot list is empty, so keys can't be saved. Apply the latest database migrations (supabase db push), then reload",
      );
    }
    const next: IntegrationData = {
      connections: conn?.connections ?? [],
      google: conn?.google ?? null,
      xPosts: conn?.x_posts ?? null,
      redirectUri: conn?.redirect_uri ?? null,
      slots: cred?.slots ?? [],
      cursor: cur,
      chytr: chy,
    };
    setData(next);
    setLoadErrors(errors);
    setLoaded(true);
    return next;
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // OAuth callback lands here with ok / err / provider.
  useEffect(() => {
    const okParam = search.get("ok");
    const errParam = search.get("err");
    const provider = search.get("provider");
    if (!okParam && !errParam) return;
    const name = PROVIDERS.find((p) => p.oauth === provider)?.name ?? provider ?? "";
    if (okParam === "1") setNotice({ kind: "ok", text: `${name ? `${name} · ` : ""}Account connected` });
    else if (okParam === "install" && provider === "github")
      setNotice({ kind: "ok", text: "GitHub App installed on the org. Use Add account on GitHub to authorize wiki writes for your user." });
    else if (errParam) setNotice({ kind: "err", text: `${name ? `${name} · ` : ""}Connection failed: ${connectErrorText(errParam)}` });
    if (typeof window !== "undefined") window.history.replaceState(null, "", window.location.pathname);
  }, [search]);

  const states = useMemo(() => PROVIDERS.map((p) => providerState(p, data)), [data]);
  const signing = useMemo(() => providerState(OAUTH_SIGNING, data), [data]);
  const activeCount = states.filter((s) => s.active).length;
  const counts = [states.length, activeCount, states.length - activeCount];
  const visible = states.filter((s) => matchesTab(s, tab) && matchesQuery(s, query));

  function resetPanel() {
    setEditKey(null);
    setDrafts({});
    setLabel("");
    setXLimit(null);
    setRemoveTarget(null);
    setConfirmClear(false);
    setRevealed(null);
    setPanelMsg(null);
  }

  function selectTab(i: Tab) {
    setTab(i);
    setOpen(null);
    setQuery("");
    setNotice(null);
    resetPanel();
  }

  function toggle(id: string, mode: Mode) {
    setNotice(null);
    resetPanel();
    setOpen((o) => (o && o.id === id && o.mode === mode ? null : { id, mode }));
  }

  /** Reload after a write; report and follow an Active/Inactive flip. */
  async function finish(def: ProviderDef, msg: string, keepOpen = false) {
    const before = def === OAUTH_SIGNING ? signing.active : states.find((s) => s.def.id === def.id)?.active;
    const next = await load();
    const after = providerState(def, next).active;
    const flipped = def !== OAUTH_SIGNING && before !== after;
    setNotice({ kind: "ok", text: `${def.name} · ${msg}${flipped ? ` · Now ${after ? "active" : "inactive"}` : ""}` });
    if (flipped && tab !== 0) {
      setTab(after ? 1 : 2);
      setQuery("");
    }
    if (!keepOpen) {
      setOpen(null);
      resetPanel();
    }
  }

  async function writeField(f: FieldDef, value: string): Promise<string | null> {
    const s = f.source;
    if (s.kind === "slot") {
      const r = await apiSend<{ message?: string }>("/cockpit/api/integrations/credentials", "POST", {
        action: "set",
        integration_key: s.key,
        slot: s.slot,
        value,
      });
      return r.message ?? null;
    }
    if (s.kind === "cursor") {
      await apiSend("/cockpit/api/integrations/cursor", "POST", { [s.field]: value.trim() });
      return null;
    }
    await apiSend("/cockpit/api/integrations/chytr", "POST", { [s.field]: value.trim() });
    return null;
  }

  async function saveFields(p: ProviderState, list: FieldState[]) {
    const pending = list.filter((f) => (drafts[fkey(f.def)] ?? "").trim());
    if (!pending.length) return;
    setBusy(true);
    setPanelMsg(null);
    let lastMsg: string | null = null;
    try {
      for (const f of pending) lastMsg = (await writeField(f.def, drafts[fkey(f.def)])) ?? lastMsg;
      const what = pending.length === 1 && editKey ? `${pending[0].def.label} updated` : "Setup saved";
      await finish(p.def, lastMsg ? `${what} · ${lastMsg}` : what);
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
      // Partial multi-field saves still landed; refresh so the counts are true.
      await load();
    } finally {
      setDrafts((d) => {
        const n = { ...d };
        for (const f of pending) delete n[fkey(f.def)];
        return n;
      });
      setBusy(false);
    }
  }

  async function generate(p: ProviderState, f: FieldState) {
    setBusy(true);
    setPanelMsg(null);
    try {
      let value: string;
      if (f.def.source.kind === "slot") {
        const r = await apiSend<{ value?: string }>("/cockpit/api/integrations/credentials", "POST", {
          action: "generate",
          integration_key: f.def.source.key,
          slot: f.def.source.slot,
        });
        if (!r.value) throw new Error("No value returned");
        value = r.value;
      } else {
        value = randomSyncKey();
        await apiSend("/cockpit/api/integrations/chytr", "POST", { sync_key: value });
      }
      setRevealed({ key: fkey(f.def), value });
      await finish(p.def, `${f.def.label} generated`, true);
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function clearField(p: ProviderState, f: FieldState) {
    if (f.def.source.kind !== "slot") return;
    setBusy(true);
    setPanelMsg(null);
    try {
      await apiSend("/cockpit/api/integrations/credentials", "POST", {
        action: "clear",
        integration_key: f.def.source.key,
        slot: f.def.source.slot,
      });
      await finish(p.def, `${f.def.label} cleared`);
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy(false);
      setConfirmClear(false);
    }
  }

  async function connect(p: ProviderDef, accountLabel = label) {
    if (!p.oauth) return;
    setBusy(true);
    setPanelMsg(null);
    try {
      const res = await apiSend<{ authorize_url: string }>("/cockpit/api/integrations/connect", "POST", {
        provider: p.oauth,
        label: accountLabel.trim() || undefined,
        returnTo: `${window.location.origin}/settings/integrations`,
      });
      if (!res.authorize_url) throw new Error("no authorize_url");
      window.location.href = res.authorize_url;
    } catch (e) {
      setPanelMsg({ kind: "err", text: connectErrorText(errText(e)) });
      setBusy(false);
    }
  }

  async function disconnect(p: ProviderState, c: Connection) {
    setBusy(true);
    setPanelMsg(null);
    try {
      await apiSend("/cockpit/api/integrations/revoke", "POST", { connectionId: c.id });
      await finish(p.def, "Account disconnected");
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy(false);
      setRemoveTarget(null);
    }
  }

  async function saveXLimit(p: ProviderState, value: string) {
    setBusy(true);
    setPanelMsg(null);
    try {
      await apiSend("/cockpit/api/integrations/x-posts", "PATCH", { daily_limit: Number(value) });
      await finish(p.def, "Daily post limit saved", true);
      setXLimit(null);
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function xPostsPanel(p: ProviderState) {
    const x = data.xPosts;
    if (!x?.managed) return null;
    const saved = x.daily_limit === null ? "" : String(x.daily_limit);
    const value = xLimit ?? saved;
    return (
      <>
        <div className="int2-mini">Scheduled posts</div>
        <div className="int2-fact">
          <span>
            Posting
            {xPostLines(x).map((l) => (
              <small key={l.text} className={l.bad ? "int2-bad" : undefined}>
                {l.text}
              </small>
            ))}
          </span>
        </div>
        <label className="int2-lbl">
          Most posts per day
          <small>All X accounts together. Each reply in a thread and each repost counts. X charges for every post. 0 stops posting.</small>
          <input
            type="number"
            min={0}
            max={9999}
            step={1}
            value={value}
            data-testid="x-daily-limit"
            onChange={(e) => setXLimit(e.target.value)}
          />
        </label>
        <div className="int2-end">
          <button
            type="button"
            className="int2-solid"
            disabled={busy || value === saved || !/^\d{1,4}$/.test(value)}
            onClick={() => void saveXLimit(p, value)}
          >
            {busy ? "Saving…" : "Save limit"}
          </button>
        </div>
      </>
    );
  }

  async function chytrAction(kind: "test" | "backfill") {
    setBusy(true);
    setPanelMsg(null);
    try {
      if (kind === "test") {
        const r = await apiSend<{ ok: boolean; error?: string; hint?: string }>(
          "/cockpit/api/integrations/chytr/test",
          "POST",
        );
        setPanelMsg(
          r.ok
            ? { kind: "ok", text: "Connection OK" }
            : { kind: "err", text: r.error || r.hint || "Chytr test failed" },
        );
      } else {
        const r = await apiSend<{
          ok: boolean;
          error?: string;
          backfill?: { pushed?: number; batches?: number; done?: boolean };
        }>("/cockpit/api/integrations/chytr/backfill", "POST", { max_batches: 5, batch_size: 200 });
        if (!r.ok) setPanelMsg({ kind: "err", text: r.error || "Backfill failed" });
        else {
          const b = r.backfill;
          setPanelMsg({
            kind: "ok",
            text: `Backfill pushed ${b?.pushed ?? 0} rows across ${b?.batches ?? 0} pages${b?.done ? " · done" : " · run again until done"}`,
          });
          await load();
        }
      }
    } catch (e) {
      setPanelMsg({ kind: "err", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function input(f: FieldState, id: string) {
    const k = fkey(f.def);
    const v = drafts[k] ?? "";
    const set = (val: string) => setDrafts((d) => ({ ...d, [k]: val }));
    const ph = f.def.placeholder ?? (f.isSet && f.def.secret ? "Saved · enter a new value to replace" : "");
    return f.def.multiline ? (
      <textarea id={id} rows={4} value={v} placeholder={ph} autoComplete="off" spellCheck={false} onChange={(e) => set(e.target.value)} />
    ) : (
      <input
        id={id}
        type={f.def.secret ? "password" : "text"}
        value={v}
        placeholder={ph}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => set(e.target.value)}
      />
    );
  }

  function reveal(f: FieldState) {
    if (!revealed || revealed.key !== fkey(f.def)) return null;
    return (
      <div className="int2-reveal" role="status">
        <span>Copy now, shown once</span>
        <code>{revealed.value}</code>
        <button
          type="button"
          className="int2-link"
          onClick={() => void navigator.clipboard?.writeText(revealed.value)}
        >
          Copy
        </button>
      </div>
    );
  }

  function fallbackNote(f: FieldState): string | null {
    if (f.def.source.kind !== "slot") return null;
    if (isAnthropicKey(f.def)) return "No environment fallback. Clearing it stops Anthropic calls until a new key is saved.";
    if (f.slot?.env_name) return `Clearing removes the workspace value only; the legacy store or ${f.slot.env_name} may still apply.`;
    return "Clearing removes the workspace value only; a legacy value may still apply.";
  }

  function panel(p: ProviderState, mode: Mode) {
    const d = p.def;
    const editing = editKey ? p.fields.find((f) => fkey(f.def) === editKey) ?? null : null;
    let title: string;
    if (removeTarget) title = "Disconnect account?";
    else if (mode === "add") title = `Add a ${d.name} account`;
    else if (editing) title = `${editing.isSet ? "Update" : "Add"} ${editing.def.label}`;
    else if (mode === "setup") title = `Set up ${d.name}`;
    else title = `${d.name} settings`;

    let body: React.ReactNode;
    if (removeTarget) {
      body = (
        <>
          <p>
            Disconnect {connectionLabel(removeTarget)} from {d.name}? Other accounts stay connected.
          </p>
          <div className="int2-end">
            <button type="button" onClick={() => setRemoveTarget(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="int2-solid int2-danger" disabled={busy} onClick={() => void disconnect(p, removeTarget)}>
              {busy ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        </>
      );
    } else if (mode === "add") {
      body = (
        <>
          <p>{d.info}</p>
          <label className="int2-lbl">
            Account label (optional)
            <input value={label} maxLength={42} placeholder="e.g. Work" onChange={(e) => setLabel(e.target.value)} />
          </label>
          <div className="int2-end">
            <button type="button" onClick={() => toggle(d.id, "add")} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="int2-solid" disabled={busy} onClick={() => void connect(d)}>
              {busy ? "Opening…" : `Continue with ${d.name}`}
            </button>
          </div>
        </>
      );
    } else if (editing) {
      const k = fkey(editing.def);
      const canClear = editing.def.source.kind === "slot" && editing.origin === "workspace";
      body = (
        <>
          <p>{d.info}</p>
          <label className="int2-lbl">
            {editing.def.label}
            <small>{fieldStatusLine(editing)}</small>
            {input(editing, `int2-${k}`)}
          </label>
          {reveal(editing)}
          {confirmClear ? (
            <div className="int2-confirm">
              <span>
                Clear {editing.def.label}? {fallbackNote(editing)}
              </span>
              <div className="int2-end">
                <button type="button" onClick={() => setConfirmClear(false)} disabled={busy}>
                  Cancel
                </button>
                <button type="button" className="int2-solid int2-danger" disabled={busy} onClick={() => void clearField(p, editing)}>
                  Clear
                </button>
              </div>
            </div>
          ) : null}
          <div className="int2-between">
            <small>{editing.def.secret ? "Write-only. Saved values are never shown again." : ""}</small>
            <div className="int2-end int2-tight">
              {editing.generatable ? (
                <button type="button" className="int2-link" disabled={busy} onClick={() => void generate(p, editing)}>
                  Generate
                </button>
              ) : null}
              {canClear && !confirmClear ? (
                <button type="button" className="int2-link int2-quiet" disabled={busy} onClick={() => setConfirmClear(true)}>
                  Clear
                </button>
              ) : null}
            </div>
          </div>
          <div className="int2-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                resetPanel();
              }}
            >
              Back
            </button>
            <button
              type="button"
              className="int2-solid"
              disabled={busy || !(drafts[k] ?? "").trim()}
              onClick={() => void saveFields(p, [editing])}
            >
              {busy ? "Saving…" : isAnthropicKey(editing.def) ? "Verify & save" : "Save changes"}
            </button>
          </div>
        </>
      );
    } else if (mode === "setup") {
      const single = p.fields.length === 1 ? p.fields[0] : null;
      const any = p.fields.some((f) => (drafts[fkey(f.def)] ?? "").trim());
      const saveLabel = isAnthropicKey(p.fields[0].def)
        ? "Verify & save"
        : d.id === "instagram" || d.id === "tiktok"
          ? "Save app settings"
          : `Add ${d.name}`;
      body = (
        <>
          <p>{d.info}</p>
          {p.fields.map((f) => {
            const k = fkey(f.def);
            return (
              <div key={k}>
                <label className="int2-lbl">
                  {f.def.label}
                  {f.isSet ? <small>{fieldStatusLine(f)}</small> : null}
                  {input(f, `int2-${k}`)}
                </label>
                {reveal(f)}
              </div>
            );
          })}
          <div className="int2-between">
            <small>Write-only. Saved values are never shown again.</small>
            {single?.generatable ? (
              <button type="button" className="int2-link" disabled={busy} onClick={() => void generate(p, single)}>
                Generate
              </button>
            ) : null}
          </div>
          <div className="int2-end">
            <button type="button" disabled={busy} onClick={() => toggle(d.id, "setup")}>
              Cancel
            </button>
            <button type="button" className="int2-solid" disabled={busy || !any} onClick={() => void saveFields(p, p.fields)}>
              {busy ? "Saving…" : saveLabel}
            </button>
          </div>
        </>
      );
    } else {
      body = (
        <>
          <p>{d.info}</p>
          {d.oauth ? (
            <>
              <div className="int2-mini">Accounts</div>
              {p.accounts.length === 0 ? (
                <div className="int2-fact">
                  <span>
                    No accounts connected<small>Use Add account to authorize one.</small>
                  </span>
                </div>
              ) : (
                p.accounts.map((c) => {
                  const lines = d.id === "google" ? googleSyncLines(data.google, c.id) : [];
                  return (
                  <div className="int2-fact" key={c.id}>
                    <span>
                      {connectionLabel(c)}
                      {c.created_at ? <small>Since {new Date(c.created_at).toLocaleDateString()}</small> : null}
                      {lines.map((l) => (
                        <small key={l.text} className={l.bad ? "int2-bad" : undefined}>
                          {l.text}
                        </small>
                      ))}
                    </span>
                    {lines.some((l) => l.signIn) ? (
                      <button type="button" className="int2-link" disabled={busy} onClick={() => void connect(d, c.label ?? "")}>
                        Sign in again
                      </button>
                    ) : null}
                    <button type="button" className="int2-link" disabled={busy} onClick={() => setRemoveTarget(c)}>
                      Disconnect
                    </button>
                  </div>
                  );
                })
              )}
              <button
                type="button"
                className="int2-action int2-add"
                onClick={() => {
                  resetPanel();
                  setOpen({ id: d.id, mode: "add" });
                }}
              >
                Add account
              </button>
            </>
          ) : null}
          {d.id === "x" ? xPostsPanel(p) : null}
          <div className="int2-mini">{d.oauth ? "App credentials" : "Configuration"}</div>
          {d.oauth && data.redirectUri ? (
            <div className="int2-fact">
              <span>
                Redirect address<small>Register exactly this address with {d.name}: {data.redirectUri}</small>
              </span>
              <button type="button" className="int2-link" onClick={() => void navigator.clipboard?.writeText(data.redirectUri ?? "")}>
                Copy
              </button>
            </div>
          ) : null}
          {p.fields.map((f) => (
            <div className="int2-fact" key={fkey(f.def)}>
              <span>
                {f.def.label}
                <small>{fieldStatusLine(f)}</small>
              </span>
              <button
                type="button"
                className="int2-link"
                onClick={() => {
                  setPanelMsg(null);
                  setRevealed(null);
                  setConfirmClear(false);
                  setEditKey(fkey(f.def));
                }}
              >
                {f.isSet ? "Edit" : f.generatable ? "Set up" : "+ Add"}
              </button>
            </div>
          ))}
          {d.id === "chytr" ? (
            <div className="int2-end">
              <button type="button" className="int2-action" disabled={busy} onClick={() => void chytrAction("test")}>
                Test connection
              </button>
              <button type="button" className="int2-action" disabled={busy} onClick={() => void chytrAction("backfill")}>
                Backfill 5 pages
              </button>
            </div>
          ) : null}
        </>
      );
    }

    return (
      <div className="int2-config">
        <div className="int2-between">
          <strong>{title}</strong>
          <button
            type="button"
            className="int2-close"
            aria-label="Close setup"
            onClick={() => {
              setOpen(null);
              resetPanel();
            }}
          >
            ×
          </button>
        </div>
        {body}
        {panelMsg ? (
          <div className={`int2-feedback ${panelMsg.kind === "err" ? "int2-err" : ""}`} role="status" aria-live="polite">
            {panelMsg.text}
          </div>
        ) : null}
      </div>
    );
  }

  function row(p: ProviderState) {
    const d = p.def;
    const expanded = open?.id === d.id;
    const management = p.active && !d.oauth;
    const mode: Mode = d.oauth ? "add" : management ? "manage" : "setup";
    const main = d.oauth ? "Add account" : p.active ? "Manage" : d.action;
    const identityMode: Mode = p.active || d.oauth ? "manage" : "setup";
    return (
      <div className={`int2-item${expanded ? " int2-selected" : ""}`} key={d.id} data-testid={`integration-${d.id}`}>
        <div className="int2-line">
          <button type="button" className="int2-identity" onClick={() => toggle(d.id, identityMode)} aria-expanded={expanded}>
            <span className="int2-logo" aria-hidden="true">
              {d.glyph}
            </span>
            <span>
              <strong>{d.name}</strong>
              <small>{purposeLine(p, data)}</small>
            </span>
          </button>
          <span className="int2-state">
            {p.active ? <span className="int2-dot" aria-hidden="true" /> : null}
            <span>{p.status}</span>
          </span>
          <div className="int2-tools">
            <button type="button" className={management ? "int2-manage" : "int2-action"} onClick={() => toggle(d.id, mode)}>
              {main}
            </button>
            {d.oauth ? (
              <button type="button" className="int2-more" aria-label={`Manage ${d.name}`} onClick={() => toggle(d.id, "manage")}>
                ›
              </button>
            ) : null}
          </div>
        </div>
        {expanded && open ? panel(p, open.mode) : null}
      </div>
    );
  }

  return (
    <main className="int2" data-testid="integrations-page">
      <div className="int2-crumb">Settings · Organization</div>
      <h1>Integrations</h1>
      <div className="int2-tabs" role="tablist" aria-label="Integrations">
        {TAB_NAMES.map((n, i) => (
          <button
            key={n}
            type="button"
            role="tab"
            className="int2-tab"
            aria-selected={tab === i}
            onClick={() => selectTab(i as Tab)}
          >
            <TabIcon i={i} />
            {n} <b>{loaded ? counts[i] : "–"}</b>
          </button>
        ))}
      </div>
      <div className="int2-page" role="tabpanel">
        <div className="int2-search">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <input
            type="search"
            value={query}
            placeholder={SEARCH_PLACEHOLDER[tab]}
            aria-label="Search integrations"
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(null);
              setNotice(null);
              resetPanel();
            }}
          />
          <small>{SEARCH_HINT[tab]}</small>
        </div>
        {notice ? (
          <div className={`int2-feedback int2-between ${notice.kind === "err" ? "int2-err" : ""}`} role="status" aria-live="polite">
            <span style={{ flex: 1 }}>{notice.text}</span>
            <button type="button" className="int2-close" aria-label="Dismiss" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        ) : null}
        {loadErrors.length ? (
          <div className="int2-feedback int2-err" role="alert">
            Could not load everything: {loadErrors.join(" · ")}
          </div>
        ) : null}
        {!loaded ? <div className="int2-empty">Loading…</div> : null}
        {loaded
          ? GROUPS.map((g) => {
              const list = visible.filter((s) => s.def.group === g);
              if (!list.length) return null;
              return (
                <section key={g}>
                  <div className="int2-mini">{g}</div>
                  {list.map(row)}
                </section>
              );
            })
          : null}
        {loaded && !visible.length ? (
          <button type="button" className="int2-new" onClick={() => selectTab(0)}>
            {query ? "No matches · Browse all integrations" : "Browse all integrations"}
          </button>
        ) : null}
        {loaded && tab === 1 && visible.length > 0 && counts[2] > 0 ? (
          <button type="button" className="int2-new" onClick={() => selectTab(2)}>
            + Add an integration
          </button>
        ) : null}
        {loaded && tab === 0 && !query ? (
          <section>
            <div className="int2-mini">Shared settings</div>
            {row(signing)}
          </section>
        ) : null}
      </div>
      <div className="int2-foot">
        Secrets are write-only and stored in Vault. A slot left unset falls back to the legacy store or environment, except the
        Anthropic key.
      </div>
    </main>
  );
}
