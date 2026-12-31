"use client";
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import { type AgentWakes, hoursFromWindow, windowFromHours } from "@/lib/agentWakes";
import Link from "next/link";

const PATH = "/cockpit/api/agent-wakes";

export function AgentWakesPanel() {
  const [data, setData] = useState<AgentWakes | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState("");
  const [err, setErr] = useState("");

  const [tz, setTz] = useState("");
  const [dailyLimit, setDailyLimit] = useState("");
  const [hoursMode, setHoursMode] = useState<"any" | "limited" | "custom">("any");
  const [from, setFrom] = useState(9);
  const [to, setTo] = useState(17);
  const [weekdaysOnly, setWeekdaysOnly] = useState(false);
  const [meetingId, setMeetingId] = useState("");

  const applyForm = useCallback((d: AgentWakes) => {
    setTz(d.timezone);
    setDailyLimit(d.daily_limit != null ? String(d.daily_limit) : "");
    const h = hoursFromWindow(d.hours);
    if (h === "custom") setHoursMode("custom");
    else if (h === null) setHoursMode("any");
    else { setHoursMode("limited"); setFrom(h.from); setTo(h.to); setWeekdaysOnly(h.weekdaysOnly); }
    setMeetingId(d.meeting_runtime_id ?? "");
  }, []);

  useEffect(() => {
    apiGet<AgentWakes>(PATH).then((d) => { setData(d); applyForm(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [applyForm]);

  const save = useCallback((body: Record<string, unknown>, done: string) => {
    setBusy(true); setFlash(""); setErr("");
    apiSend<AgentWakes>(PATH, "PATCH", body)
      .then((d) => { setData(d); applyForm(d); setFlash(done); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "Save failed"))
      .finally(() => setBusy(false));
  }, [applyForm]);

  if (loading || !data || !data.managed) return null;

  const on = data.wakes_on;
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const enabledAgents = data.agents.filter((a) => a.enabled);
  const timezones = ["UTC", ...Intl.supportedValuesOf("timeZone")];
  const hasCursor = data.agents.some((a) => a.kind === "cursor_cloud");

  const onSave = () => {
    const body: Record<string, unknown> = {
      timezone: tz,
      daily_limit: dailyLimit ? Number(dailyLimit) : null,
      meeting_runtime_id: meetingId || null,
    };
    if (hoursMode === "any") body.hours = null;
    else if (hoursMode === "limited") body.hours = windowFromHours({ from, to, weekdaysOnly }, tz);
    save(body, "Saved");
  };

  const toggleWakes = () => {
    if (!on && !window.confirm("Turn on agent wake-ups? Every wake uses your own Claude or Cursor plan. Each agent stops at its daily limit.")) return;
    save({ wakes_on: !on }, on ? "Agent wake-ups off" : "Agent wake-ups on");
  };

  const saveLimit = (id: string, val: string) => save({ runtime_id: id, runtime_daily_limit: val ? Number(val) : null }, "Limit updated");
  const saveRepo = (id: string, val: string) => save({ runtime_id: id, repo_url: val || null }, "Repository updated");

  return (
    <section className="settings-card">
      <h2>Agent wake-ups</h2>
      <span className={`chip ${on ? "chip-ok" : "chip-off"}`}>{on ? "on" : "off"}</span>
      <p className="muted">When this is on, chytr wakes an agent when a task moves to Todo and when a routine is due. Every wake uses your own Claude or Cursor plan.</p>
      <button type="button" className={on ? "btn" : "btn btn-primary"} onClick={toggleWakes} disabled={busy}>
        {on ? "Turn off agent wake-ups" : "Turn on agent wake-ups"}
      </button>

      {data.next_steps.length > 0 && (
        <><h3>Still to do</h3><ul>{data.next_steps.map((s, i) => <li key={i}>{s}</li>)}</ul></>
      )}

      <div className="settings-grid" style={{ marginTop: "1rem" }}>
        <div className="form-field">
          <label htmlFor="tz">Time zone</label>
          <input id="tz" list="tz-list" value={tz} onChange={(e) => setTz(e.target.value)} disabled={busy} />
          <datalist id="tz-list">{timezones.map((z) => <option key={z} value={z} />)}</datalist>
          <small className="muted">Schedules are read in this time zone.</small>
          {tz === "UTC" && browserTz !== "UTC" && (
            <button type="button" className="btn" onClick={() => setTz(browserTz)} disabled={busy}>Use {browserTz}</button>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="dl">Daily wake limit</label>
          <input id="dl" type="number" min={0} max={9999} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} disabled={busy} />
          <small className="muted">Per agent. Leave empty for no limit.</small>
        </div>
        <div className="form-field">
          <label htmlFor="hm">Hours</label>
          <select id="hm" value={hoursMode}
            onChange={(e) => setHoursMode(e.target.value as "any" | "limited" | "custom")} disabled={busy}>
            {hoursMode === "custom" && <option value="custom">Set by hand</option>}
            <option value="any">Any hour</option>
            <option value="limited">Only these hours</option>
          </select>
          {hoursMode === "limited" && (
            <>
              <label>From <input type="number" min={0} max={23} value={from} onChange={(e) => setFrom(Number(e.target.value))} disabled={busy} /></label>
              <label>Last start hour <input type="number" min={0} max={23} value={to} onChange={(e) => setTo(Number(e.target.value))} disabled={busy} /></label>
              <label><input type="checkbox" checked={weekdaysOnly} onChange={(e) => setWeekdaysOnly(e.target.checked)} disabled={busy} /> Weekdays only</label>
            </>
          )}
        </div>
        <div className="form-field">
          <label htmlFor="mr">Agent for meeting notes</label>
          <select id="mr" value={meetingId} onChange={(e) => setMeetingId(e.target.value)} disabled={busy}>
            <option value="">None</option>
            {enabledAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <small className="muted">It turns saved meeting notes into follow-up tasks. Then turn on Meeting follow-ups under Queues.</small>
        </div>
      </div>

      <button type="button" className="btn btn-primary" onClick={onSave} disabled={busy}>Save</button>
      {flash && <div className="flash-ok">{flash}</div>}
      {err && <div className="error">{err}</div>}

      <h3>Wakes today</h3>
      <table className="data-table">
        <thead><tr>
          <th>Agent</th><th>Today</th><th>Waiting</th><th>Last wake</th><th>Limit</th>
          {hasCursor && <th>Repository</th>}
        </tr></thead>
        <tbody>
          {data.agents.map((a) => (
            <tr key={a.id}>
              <td>{a.name}</td>
              <td>{a.wakes_left_today === null ? `${a.wakes_today}, no limit` : `${a.wakes_today} of ${a.daily_wake_limit ?? data.daily_limit}`}</td>
              <td>{a.waiting}</td>
              <td>{a.last_wake
                ? `${new Date(a.last_wake.at).toLocaleString()} ${a.last_wake.status === "sent" ? "worked" : a.last_wake.error ?? ""}`
                : "—"}</td>
              <td>
                <input type="number" min={0} max={9999} placeholder="default" style={{ width: "6.5rem" }} aria-label={`Daily limit of ${a.name}`}
                  defaultValue={a.daily_wake_limit ?? ""} disabled={busy}
                  key={`l-${a.id}-${a.daily_wake_limit}`}
                  onBlur={(e) => {
                    const v = e.target.value;
                    const cur = a.daily_wake_limit;
                    if (v === "" ? cur !== null : Number(v) !== cur) saveLimit(a.id, v);
                  }} />
              </td>
              {hasCursor && (
                <td>
                  {a.kind === "cursor_cloud" && <input type="text" aria-label={`Repository of ${a.name}`} placeholder="https://github.com/…" defaultValue={a.repo_url ?? ""} disabled={busy}
                    key={`r-${a.id}-${a.repo_url}`}
                    onBlur={(e) => { if (e.target.value !== (a.repo_url ?? "")) saveRepo(a.id, e.target.value); }} />}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      <p>
        {data.chief_of_staff_runtime_id === null
          ? <>No chief of staff agent is set. Blocked tasks wait for you. <Link href="/escalations">Choose one</Link></>
          : data.escalation_wakes !== "ready"
            ? data.escalation_wakes
            : null}
      </p>
    </section>
  );
}
