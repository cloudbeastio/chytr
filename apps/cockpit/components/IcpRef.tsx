"use client";

import { useEffect, useState } from "react";
import { EntityRef } from "@/components/EntityRef";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";

/**
 * IcpRef (T#######, design §2 "Campaign: ICP plain slugs" + "Account: ICP
 * profile not linked") — an ICP profile reference that opens the record.
 *
 * Two call sites need it and neither carries enough to render a link on its
 * own: an account row has `icp_id` but no name, and a campaign row (via
 * `campaign_icps`) carries only text slugs (`icp_slugs`, `lib/cbmain.ts`).
 * So this resolves both against the active-profile list once per page and
 * hands the result to `EntityRef`.
 *
 * It never invents a link: a slug with no matching active profile (a retired
 * version, a slug the list does not carry) renders as the slug text, which is
 * exactly what `EntityRef` does with a missing id. Same discipline as the
 * fuzzy-match rule — degrade honestly rather than guess an id.
 */

export type IcpProfileRef = {
  id: string;
  name: string | null;
  slug: string | null;
  version: number | null;
};

/** One fetch per page load, shared by every IcpRef on screen. */
let profilesPromise: Promise<IcpProfileRef[]> | null = null;

function loadIcpProfiles(): Promise<IcpProfileRef[]> {
  if (!profilesPromise) {
    profilesPromise = apiGet<{ items: IcpProfileRef[] }>("/cockpit/api/icp-profiles")
      .then((res) => res.items || [])
      .catch(() => {
        // Let the next mount retry — an unreachable list must not permanently
        // strip the links, and the caller still renders the slug meanwhile.
        profilesPromise = null;
        return [];
      });
  }
  return profilesPromise;
}

export function useIcpProfiles(): IcpProfileRef[] {
  const [items, setItems] = useState<IcpProfileRef[]>([]);
  useEffect(() => {
    let cancelled = false;
    void loadIcpProfiles().then((rows) => {
      if (!cancelled) setItems(rows);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // On a drawer refresh tick, drop the shared cache and re-read, so a profile
  // renamed or added elsewhere in the drawer is not left showing a stale name.
  useOnDrawerRefresh(() => {
    profilesPromise = null;
    void loadIcpProfiles().then(setItems);
  });
  return items;
}

function profileLabel(p: IcpProfileRef, fallback: string): string {
  const base = p.name || p.slug || fallback;
  return p.version ? `${base} v${p.version}` : base;
}

/** One ICP profile, addressed by id (accounts) or by slug (campaigns/content). */
export function IcpRef({
  id,
  slug,
  profiles,
}: {
  id?: string | null;
  slug?: string | null;
  /** Pass a list from `useIcpProfiles` when rendering many refs in one view. */
  profiles?: IcpProfileRef[];
}) {
  const fetched = useIcpProfiles();
  const rows = profiles ?? fetched;
  const wanted = (id || "").trim();
  const wantedSlug = (slug || "").trim();
  const match = wanted
    ? rows.find((p) => p.id === wanted)
    : rows.find((p) => (p.slug || "") === wantedSlug);
  const fallback = wantedSlug || "ICP profile";

  return (
    <EntityRef
      table="icp_profiles"
      id={match?.id || wanted || null}
      label={match ? profileLabel(match, fallback) : wantedSlug || undefined}
      noGlyph
    />
  );
}

/** The campaign list's ICP column — a set of slugs, each its own link. */
export function IcpRefList({ slugs }: { slugs: string[] }) {
  const profiles = useIcpProfiles();
  if (!slugs.length) return <>—</>;
  return (
    <span className="entity-ref-list">
      {slugs.map((s, i) => (
        <span key={`${s}:${i}`}>
          {i > 0 ? ", " : null}
          <IcpRef slug={s} profiles={profiles} />
        </span>
      ))}
    </span>
  );
}
