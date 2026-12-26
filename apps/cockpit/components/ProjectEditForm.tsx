"use client";

import { useDomains } from "@/components/DomainsProvider";
import { useEffect, useState } from "react";
import { AccountPicker } from "@/components/AccountPicker";
import { EntitySelect } from "@/components/EntitySelect";
import { RecordPicker } from "@/components/RecordPicker";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  PROJECT_CLASSIFICATION_VALUES,
  PROJECT_DISPATCH_MODES,
  PROJECT_EDITABLE_FIELDS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_VALUES,
  PROJECT_TYPE_LABELS,
  PROJECT_TYPE_VALUES,
  type RuntimeBindingOption,
} from "@/lib/projects";

/**
 * Project field editors — rollout 7c-0a, extended 2026-08-07 at the operator's request.
 *
 * The field list here is the CLIENT half of the allow-list; the server half in
 * `app/cockpit/api/projects/[id]/route.ts` is the one that actually enforces it
 * (both import `PROJECT_EDITABLE_FIELDS`, so the form cannot drift into
 * offering a field the route would reject). A client-only allow-list is not an
 * allow-list — anyone can post to the route directly.
 *
 * Two additions, both the operator's explicit instruction (highest precedence), both
 * replacing something that was previously a uuid box or simply absent:
 *
 *  - **Accounts are pickers, not uuid fields** (*"it needs a dropdown for
 *    account — or predictive search"*). Predictive rather than a `<select>`:
 *    cb-main holds 1,372 accounts, which is a list you scroll past rather than
 *    a control you use. See `AccountPicker`.
 *  - **The runtime binding is editable here** (*"edit page also doesn't have a
 *    runtime binding dropdown list"*). 7c-0a deliberately withheld it as
 *    "7c-iv's job"; the operator has now asked for it, so it ships — but as a PAIR, with
 *    each runtime showing which modes it can actually satisfy, because
 *    `trg_projects_dispatch_mode_validate` refuses an unsatisfiable
 *    combination. The database remains the boundary; the dropdown just stops
 *    the operator discovering that as an error.
 *
 * Four more editors, 2026-08-09 (task dce44e94 — the operator: *"I really need the
 * project field updates so I can close out and merge projects correctly"*):
 *
 *  - **The party pickers** (end customer, bill-to). These columns shipped in
 *    party-roles Phase 1b with no editor anywhere in Cockpit, so the
 *    three-party engagements the model exists for could not be recorded at all.
 *    Each is worded for the decision being made, because NULL here is a
 *    positive assertion ("same as sold-to"), not a blank.
 *  - **Deal and campaign links.** Previously withheld as "owned by the
 *    conversion and link paths" — true while the only way to set them was a
 *    conversion, and false at close-out, which is exactly when the missing link
 *    surfaces. The picker LINKS an existing record; it never mints one.
 *
 * Still absent by design: `slug` (the wiki↔cb-main sync join key).
 */
export function ProjectEditForm({
  projectId,
  project,
  onSaved,
}: {
  projectId: string;
  project: Record<string, unknown>;
  onSaved: () => void;
}) {
  const initial = Object.fromEntries(
    PROJECT_EDITABLE_FIELDS.map((f) => [f, (project?.[f] ?? "") as string]),
  ) as Record<string, string>;

  const { activeDomainOptions } = useDomains();
  const [form, setForm] = useState<Record<string, string>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[] | null>(null);
  // Per-field failures. The route no longer writes every field in one atomic
  // UPDATE (value fields go through the provenance chokepoint one at a time),
  // so a save can partially succeed — and a form that reported only "Saved"
  // would be claiming a write that did not happen.
  const [failed, setFailed] = useState<{ field: string; error: string }[]>([]);
  const [runtimes, setRuntimes] = useState<RuntimeBindingOption[]>([]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await apiGet<{ runtimes: RuntimeBindingOption[] }>(
          "/cockpit/api/runtimes/binding-options",
        );
        setRuntimes(res.runtimes ?? []);
      } catch {
        // A failed options fetch must not block the other seven editors — the
        // binding selects simply render with what is already set.
        setRuntimes([]);
      }
    })();
  }, []);

  function set(key: string, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  const boundRuntime =
    runtimes.find((r) => r.id === (form.default_runtime_id ?? "")) || null;
  const declaredMode = form.dispatch_mode ?? "";
  // Mirrors the trigger's verdict, for display only — the database still decides.
  const modeUnsatisfiable =
    !!declaredMode &&
    !!boundRuntime &&
    !boundRuntime.satisfiable.includes(declaredMode);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(null);
    setFailed([]);

    // Send only what actually changed, so an untouched field never re-stamps
    // provenance or field_history with a no-op write.
    const fields: Record<string, unknown> = {};
    for (const key of PROJECT_EDITABLE_FIELDS) {
      const next = form[key] ?? "";
      const prev = initial[key] ?? "";
      if (next !== prev) fields[key] = next === "" ? null : next;
    }
    if (Object.keys(fields).length === 0) {
      setBusy(false);
      setError("nothing changed");
      return;
    }

    try {
      const res = await apiSend<{
        updated: string[];
        failed?: { field: string; error: string }[];
      }>(`/cockpit/api/projects/${projectId}`, "PATCH", fields);
      setSaved(res.updated ?? Object.keys(fields));
      setFailed(res.failed ?? []);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="drawer-section" onSubmit={onSubmit}>
      <h3>Edit project</h3>
      {error ? <div className="error">{error}</div> : null}
      {saved?.length ? <p className="task-desc">Saved: {saved.join(", ")}</p> : null}
      {failed.length ? (
        <div className="error">
          Not saved:
          <ul>
            {failed.map((f) => (
              <li key={f.field}>
                <code>{f.field}</code> — {f.error}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <label className="field">
        <span>Name</span>
        <input
          type="text"
          value={form.name ?? ""}
          onChange={(e) => set("name", e.target.value)}
          required
        />
      </label>

      <label className="field">
        <span>Status</span>
        <select
          value={form.status ?? ""}
          onChange={(e) => set("status", e.target.value)}
        >
          {PROJECT_STATUS_VALUES.map((s) => (
            <option key={s} value={s}>
              {PROJECT_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Classification</span>
        <select
          value={form.classification ?? ""}
          onChange={(e) => set("classification", e.target.value)}
        >
          <option value="">— none —</option>
          {PROJECT_CLASSIFICATION_VALUES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Project type</span>
        <select
          value={form.project_type ?? ""}
          onChange={(e) => set("project_type", e.target.value)}
        >
          <option value="">— unset —</option>
          {PROJECT_TYPE_VALUES.map((t) => (
            <option key={t} value={t}>
              {PROJECT_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Domain</span>
        <select
          value={form.domain ?? ""}
          onChange={(e) => set("domain", e.target.value)}
        >
          <option value="">— unset (derivation fallback) —</option>
          {activeDomainOptions(form.domain).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </label>

      <EntitySelect
        label="Parent (master)"
        table="projects"
        value={form.parent_id ?? ""}
        onChange={(id) => set("parent_id", id)}
        valueKey="id"
        hint="Org-tree parent. Root projects must have no parent. Depth capped at 7 below the top."
      />

      <AccountPicker
        label="Account"
        value={form.account_id ?? ""}
        onChange={(id) => set("account_id", id)}
        hint="The account this project belongs to."
      />

      <AccountPicker
        label="Client account"
        value={form.client_account_id ?? ""}
        onChange={(id) => set("client_account_id", id)}
        hint="The client this project is run FOR under a scoped agreement — not the same as the account it belongs to ((internal agent config)). Leave empty for internal work. Superseded by the two party fields below; still written by the wiki sync, so it is shown rather than hidden."
      />

      <AccountPicker
        label="End customer"
        value={form.end_customer_account_id ?? ""}
        onChange={(id) => set("end_customer_account_id", id)}
        hint="Who the work is actually FOR, when that is not the account that contracted us — Umbrella corp on a project Acme contracted. Leave empty when the end customer IS the account above: empty asserts “same as the account”, it does not mean unknown."
      />

      <AccountPicker
        label="Bill-to"
        value={form.bill_to_account_id ?? ""}
        onChange={(id) => set("bill_to_account_id", id)}
        hint="Who receives the invoice, when that is not the account that contracted us. Setting this is a positive claim that a third party pays; leave it empty when the account above pays."
      />

      <RecordPicker
        label="Deal"
        table="deals"
        value={form.deal_id ?? ""}
        onChange={(id) => set("deal_id", id)}
        hint="The opportunity this delivery came from. Links an EXISTING deal — minting one from a project is the conversion path, not this picker."
      />

      <RecordPicker
        label="Campaign"
        table="campaigns"
        value={form.campaign_id ?? ""}
        onChange={(id) => set("campaign_id", id)}
        hint="The motion this project belongs to, if any."
      />

      <label className="field">
        <span>Runtime binding</span>
        <select
          value={form.default_runtime_id ?? ""}
          onChange={(e) => set("default_runtime_id", e.target.value)}
        >
          <option value="">— none bound —</option>
          {runtimes.map((r) => (
            <option key={r.id} value={r.id} disabled={!r.enabled}>
              {r.name || r.id}
              {r.enabled ? "" : " (disabled)"}
              {r.satisfiable.length ? ` — ${r.satisfiable.join(" + ")}` : " — no jobs"}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Dispatch mode</span>
        <select
          value={form.dispatch_mode ?? ""}
          onChange={(e) => set("dispatch_mode", e.target.value)}
        >
          <option value="">— undeclared (derived from the runtime&apos;s jobs) —</option>
          {PROJECT_DISPATCH_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
              {boundRuntime
                ? boundRuntime.satisfiable.includes(m)
                  ? ` — ${m === "drain" ? boundRuntime.drain_job : boundRuntime.instant_job}`
                  : " — not satisfiable on this runtime"
                : ""}
            </option>
          ))}
        </select>
      </label>

      {modeUnsatisfiable ? (
        <p className="binding-bad">
          ⛔ &quot;{boundRuntime?.name}&quot; has no enabled{" "}
          {declaredMode === "drain" ? "scheduled" : "instant"} job, so{" "}
          <code>{declaredMode}</code> is unsatisfiable on it —{" "}
          {declaredMode === "drain"
            ? "drain means the runtime claims its work on its next scheduled wake, and without a wake drain means never."
            : "instant means the work runs on the approve-click via ops-dispatch, and without an instant job instant means never."}{" "}
          Saving this will be refused by the database.
        </p>
      ) : null}
      {declaredMode && !form.default_runtime_id ? (
        <p className="binding-bad">
          ⛔ A declared dispatch mode requires a bound runtime (D17). Bind one, or
          set the mode back to undeclared.
        </p>
      ) : null}

      <label className="field">
        <span>Start date</span>
        <input
          type="date"
          value={(form.start_date ?? "").slice(0, 10)}
          onChange={(e) => set("start_date", e.target.value)}
        />
      </label>

      <label className="field">
        <span>End date</span>
        <input
          type="date"
          value={(form.end_date ?? "").slice(0, 10)}
          onChange={(e) => set("end_date", e.target.value)}
        />
      </label>

      <label className="field">
        <span>Repo URL</span>
        <input
          type="url"
          value={form.repo_url ?? ""}
          onChange={(e) => set("repo_url", e.target.value)}
          placeholder="https://github.com/owner/repo"
        />
      </label>

      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </button>

      <p className="task-desc drawer-footnote">
        Slug is not editable here — it is the wiki↔cb-main sync join key, and the
        route rejects it server-side even if posted directly. Every value field
        above is written through <code>apply_field_write</code> as a{" "}
        <code>human</code> write, so each change carries your name in the
        field&apos;s provenance and lands as a row in its audit history. Moving
        status to <em>completed</em> or <em>cancelled</em> requires an end date
        in the same save. The runtime binding IS editable, but its validity is
        the database&apos;s call:{" "}
        <code>trg_projects_dispatch_mode_validate</code> refuses a declared mode
        with no runtime, a disabled runtime, or a runtime with no enabled job for
        that mode, and its message is shown verbatim.
      </p>
    </form>
  );
}
