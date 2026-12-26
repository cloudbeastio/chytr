"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  LOGO_MAX_BYTES,
  LOGO_MIME_TYPES,
  type OrgProfile,
  type OrgTextField,
} from "@/lib/orgProfile";

type LogoOption = { id: string; title: string; kind: string };

const FIELDS: Array<{ key: OrgTextField; label: string; placeholder?: string }> = [
  { key: "name", label: "Name", placeholder: "Shown across Cockpit" },
  { key: "legal_name", label: "Legal name", placeholder: "If different from the name" },
  { key: "website", label: "Website", placeholder: "https://" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "address_line1", label: "Address" },
  { key: "address_line2", label: "Address line 2" },
  { key: "city", label: "City" },
  { key: "region", label: "State / region" },
  { key: "postal_code", label: "Postal code" },
  { key: "country", label: "Country" },
];

/**
 * Settings → Organization (New UI feedback, the operator 2026-12-17): the company's
 * basic info and its logo, picked from the marketing-asset library. The
 * logo shows top left in the New UI sidebar.
 */
export function OrganizationSettings() {
  const router = useRouter();
  const [org, setOrg] = useState<OrgProfile | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [logoId, setLogoId] = useState("");
  const [options, setOptions] = useState<LogoOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoBust, setLogoBust] = useState(0);

  function fill(o: OrgProfile) {
    setOrg(o);
    const next: Record<string, string> = {};
    for (const f of FIELDS) next[f.key] = o[f.key] ?? "";
    setForm(next);
    setLogoId(o.logo_asset_id ?? "");
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{
          organization: OrgProfile;
          logo_options: LogoOption[];
        }>("/cockpit/api/organization");
        if (cancelled) return;
        fill(res.organization);
        setOptions(res.logo_options ?? []);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function uploadLogo(file: File) {
    setError(null);
    setOk(null);
    // Same limits the server enforces; checked here for a fast answer.
    if (!(LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      setError("Logo must be a PNG, JPEG, WebP or GIF image.");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setError("Logo is too large (2 MB max).");
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/cockpit/api/organization/logo", {
        method: "POST",
        body,
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        organization?: OrgProfile;
        asset?: LogoOption;
      } | null;
      if (!res.ok || !json?.ok || !json.organization) {
        throw new Error(json?.error || `Upload failed (${res.status})`);
      }
      const asset = json.asset;
      if (asset) setOptions((prev) => [asset, ...prev.filter((o) => o.id !== asset.id)]);
      // Keep unsaved text edits; only the logo changed on the server.
      setOrg(json.organization);
      setLogoId(json.organization.logo_asset_id ?? "");
      setLogoBust((n) => n + 1);
      setOk("Logo uploaded.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await apiSend<{ organization: OrgProfile }>(
        "/cockpit/api/organization",
        "PATCH",
        { ...form, logo_asset_id: logoId || null },
      );
      fill(res.organization);
      setLogoBust((n) => n + 1);
      setOk("Saved.");
      // The sidebar brand reads the logo on the server.
      router.refresh();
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
          <h1>Organization</h1>
          <p>
            Your company&apos;s basic info and logo. The logo shows top left in
            the New UI.
          </p>
        </div>
      </div>

      {error ? <div className="error">{error}</div> : null}
      {ok ? <div className="flash-ok">{ok}</div> : null}

      {!org && !error ? <p className="muted">Loading…</p> : null}

      {org ? (
        <>
          <section className="settings-card">
            <h2>Logo</h2>
            <div className="settings-grid">
              <div className="form-field">
                <label htmlFor="org-logo">Marketing asset</label>
                <select
                  id="org-logo"
                  value={logoId}
                  onChange={(e) => setLogoId(e.target.value)}
                >
                  <option value="">No logo (show the name)</option>
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.title} ({o.kind})
                    </option>
                  ))}
                </select>
                <p className="muted" style={{ fontSize: "0.78rem", margin: "0.35rem 0 0" }}>
                  Lists logo and image assets from{" "}
                  <Link href="/assets">Assets</Link>.
                </p>
              </div>
              <div className="form-field">
                <label htmlFor="org-logo-upload">Upload a logo</label>
                <input
                  id="org-logo-upload"
                  type="file"
                  accept={LOGO_MIME_TYPES.join(",")}
                  disabled={busy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void uploadLogo(f);
                  }}
                />
                <p className="muted" style={{ fontSize: "0.78rem", margin: "0.35rem 0 0" }}>
                  PNG, JPEG, WebP or GIF, 2 MB max. Saved to Assets and set as the logo.
                </p>
              </div>
              <div className="form-field">
                <label>Current</label>
                {org.logo_asset_id ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className="org-logo-preview"
                    src={`/cockpit/api/organization/logo?v=${logoBust}`}
                    alt={`${org.name ?? "Organization"} logo`}
                  />
                ) : (
                  <span className="muted">None</span>
                )}
              </div>
            </div>
          </section>

          <section className="settings-card">
            <h2>Company info</h2>
            <div className="settings-grid">
              {FIELDS.map((f) => (
                <div className="form-field" key={f.key}>
                  <label htmlFor={`org-${f.key}`}>{f.label}</label>
                  <input
                    id={`org-${f.key}`}
                    value={form[f.key] ?? ""}
                    placeholder={f.placeholder}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, [f.key]: e.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          <div className="settings-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !(form.name ?? "").trim()}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}
