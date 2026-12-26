"use client";

import { useEffect, useState } from "react";
import { apiSend } from "@/lib/api/client";
import { gooseApiPath, fetchSettings } from "@/lib/goose/client";
import { GooseOrgSettings, type GooseOrgRow } from "@/components/settings/GooseOrgSettings";
import { GooseMemoryEditor } from "@/components/settings/GooseMemoryEditor";
import { GooseMemberDomains } from "@/components/settings/GooseMemberDomains";
import { GooseLearningPanel } from "@/components/settings/GooseLearningPanel";

/**
 * Settings → Goose (T#######, design §5.3 / task item 24). Personal section
 * for every user (live voice, page bar default, memory); organization
 * section for admins only. `isAdmin` comes from the page's isWorkspaceAdmin
 * check; it only decides what is shown. The org routes run requireAdmin()
 * on the server, so a member who forces the section open still gets a 403.
 */
export function GooseSettings({ isAdmin }: { isAdmin: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [liveVoice, setLiveVoice] = useState(true);
  const [barDefault, setBarDefault] = useState<"composer" | "docked">("composer");
  const [org, setOrg] = useState<GooseOrgRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetchSettings();
        if (cancelled) return;
        if (r.user) {
          setLiveVoice(r.user.live_voice_enabled);
          setBarDefault(r.user.page_bar_default);
        }
        setOrg(r.org as GooseOrgRow | null);
        setLoaded(true);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const savePersonal = async () => {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await apiSend<{ user?: { live_voice_enabled: boolean; page_bar_default: "composer" | "docked" } }>(
        gooseApiPath("settings"),
        "PATCH",
        { live_voice_enabled: liveVoice, page_bar_default: barDefault },
      );
      setOk("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const headingStyle = {
    margin: "1.2rem 0 0.6rem",
    fontSize: "0.82rem",
    textTransform: "uppercase" as const,
    letterSpacing: "0.06em",
  };

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Goose</h1>
          <p>How Goose behaves for you and, for admins, for the whole organization.</p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      {!loaded ? <p className="muted">Loading…</p> : null}

      {loaded ? (
        <>
          <h2 className="muted" style={headingStyle}>
            Personal
          </h2>

          <section className="settings-card">
            <h2>Voice and page bar</h2>
            <div className="settings-grid">
              <div className="form-field">
                <label htmlFor="goose-me-voice">
                  <input
                    id="goose-me-voice"
                    type="checkbox"
                    checked={liveVoice}
                    onChange={(e) => setLiveVoice(e.target.checked)}
                    style={{ width: "auto", marginRight: "0.45rem" }}
                  />
                  Live voice (talk to Goose out loud)
                </label>
              </div>
              <div className="form-field">
                <label htmlFor="goose-me-bar">Goose bar on pages starts as</label>
                <select
                  id="goose-me-bar"
                  value={barDefault}
                  onChange={(e) => setBarDefault(e.target.value as "composer" | "docked")}
                >
                  <option value="composer">Composer (ready to type)</option>
                  <option value="docked">Docked (out of the way)</option>
                </select>
              </div>
            </div>
            <div className="settings-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void savePersonal()}
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </section>

          <GooseMemoryEditor />

          <h2 className="muted" style={headingStyle}>
            Organization
          </h2>

          {isAdmin ? (
            <>
              {org ? (
                <GooseOrgSettings org={org} onSaved={setOrg} />
              ) : (
                <p className="muted">Organization settings could not be loaded.</p>
              )}
              <GooseMemberDomains />
              <GooseLearningPanel />
            </>
          ) : (
            <section className="settings-card settings-card-muted">
              <p className="muted" style={{ margin: 0 }}>
                Organization settings are managed by an admin.
              </p>
            </section>
          )}
        </>
      ) : null}
    </>
  );
}
