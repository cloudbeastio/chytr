"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import { timeAgo } from "@/lib/workItems";

// Above this many `insufficient_scope` denials in 24h the tile goes to warn.
// No calibrated baseline yet — a starting guess, the operator-tunable.
const INSUFFICIENT_SCOPE_WARN_24H = 25;

type PermissionHealth = {
  owner_has_admin_sentinel?: boolean | null;
  admin_sentinel_scope_count?: number | null;
  resolver_owner_scope_count?: number | null;
  feature_flag_on?: boolean | null;
  insufficient_scope_24h?: number | null;
  grant_events_24h?: number | null;
  app_context_now?: boolean | null;
  checked_at?: string | null;
};

type Kind = "good" | "warn" | "crit";

function Tile({
  n,
  label,
  kind,
}: {
  n: string | number;
  label: string;
  kind?: Kind;
}) {
  return (
    <div className="tile">
      <div className={`n ${kind || ""}`}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

export function PermissionsHealthTile() {
  const [d, setD] = useState<PermissionHealth | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{
        permission_health: PermissionHealth | null;
        forbidden?: boolean;
      }>("/cockpit/api/permission-health");
      setForbidden(!!res.forbidden);
      setD(res.permission_health || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (forbidden) {
    return (
      <div className="panel-head" style={{ marginTop: "1.25rem" }}>
        <div>
          <h2>Permissions</h2>
          <p>Not available for this user.</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="panel-head" style={{ marginTop: "1.25rem" }}>
        <div>
          <h2>Permissions</h2>
          <p>Could not read the monitor: {error}</p>
        </div>
      </div>
    );
  }

  if (!d) return null;

  const lockoutOk = d.owner_has_admin_sentinel !== false;
  const sentinelClean = (d.admin_sentinel_scope_count ?? 0) <= 0;
  const resolverLive = (d.resolver_owner_scope_count ?? 0) > 0;
  const flagOn = d.feature_flag_on !== false;
  const insufficient = d.insufficient_scope_24h ?? 0;
  const insufficientWarn = insufficient > INSUFFICIENT_SCOPE_WARN_24H;
  const appContext = d.app_context_now === true;

  const findings: string[] = [];
  if (!lockoutOk) {
    findings.push("Owner does not hold the admin sentinel — lockout risk");
  }
  if (!sentinelClean) {
    findings.push(
      "admin set carries scopes; it must carry none — this would grant over MCP",
    );
  }
  if (!resolverLive) {
    findings.push(
      "resolver returned no scopes for owner — flag off or resolver broken",
    );
  }
  if (!flagOn) {
    findings.push("grants feature flag is off — grants are ignored, floor only");
  }
  if (!appContext) {
    findings.push(
      "this page is not running under an app session; admin bypass will not fire",
    );
  }

  return (
    <div className="panel-head" style={{ marginTop: "1.25rem" }}>
      <div>
        <h2>Permissions</h2>
        <p>
          Owner lockout guard, admin-sentinel integrity, resolver liveness,
          and the grants rollout flag. Checked{" "}
          {d.checked_at ? timeAgo(d.checked_at) : "—"}.
        </p>
      </div>

      <div className="tiles">
        <Tile
          n={lockoutOk ? "OK" : "FAIL"}
          label="lockout guard"
          kind={lockoutOk ? "good" : "crit"}
        />
        <Tile
          n={d.admin_sentinel_scope_count ?? "—"}
          label="admin sentinel scopes"
          kind={sentinelClean ? "good" : "crit"}
        />
        <Tile
          n={d.resolver_owner_scope_count ?? "—"}
          label="resolver scopes (owner)"
          kind={resolverLive ? "good" : "crit"}
        />
        <Tile
          n={flagOn ? "on" : "off"}
          label="grants feature flag"
          kind={flagOn ? "good" : "warn"}
        />
        <Tile
          n={insufficient}
          label="insufficient_scope (24h)"
          kind={insufficientWarn ? "warn" : "good"}
        />
        <Tile n={d.grant_events_24h ?? 0} label="grant events (24h)" />
        <Tile
          n={appContext ? "yes" : "no"}
          label="this session is app-context"
          kind={appContext ? "good" : "warn"}
        />
      </div>

      {findings.length ? (
        <>
          <div className="subhead">
            Findings <span>active only — a clean read shows none</span>
          </div>
          <ul className="plain-list">
            {findings.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="empty">All permission-health checks read clean.</p>
      )}
    </div>
  );
}
