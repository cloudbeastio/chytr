"use client";

import { useState } from "react";
import { IconCloud } from "@/components/gooseIcons";

/**
 * Sidebar brand. With an organization logo set (Settings → Organization),
 * the New UI shows it; if it can't load (no current file, or this user can't
 * read the asset), or there is none, the text brand stays.
 */
export function BrandMark({
  logo,
  name,
}: {
  logo: boolean;
  name: string | null;
}) {
  const [failed, setFailed] = useState(false);
  if (logo && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className="brand-logo"
        src="/cockpit/api/organization/logo"
        alt={name ?? "Organization logo"}
        onError={() => setFailed(true)}
      />
    );
  }
  // Reference rail (T#######): cloud glyph + "Cockpit".
  return (
    <>
      <IconCloud className="brand-glyph" size={22} />
      Cockpit
    </>
  );
}
