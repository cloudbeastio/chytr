"use client";

import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import type { ContactCanonical } from "@/lib/cbmainOps";

/**
 * Contact identities panel — Phase 4 of the contact-canonical rollup
 * ((internal design doc) §4.4).
 *
 * Renders one person's identity family as a chip list, master first, each chip
 * carrying the address and its link_kind. Before this panel the drawer hid
 * `canonical_contact_id` outright (spec C15), so a person with two addresses
 * looked like two unrelated contacts with no way to tell from the UI.
 *
 * READ-ONLY in this phase, deliberately: there is no link or unlink control.
 * Creating a canonical link is a human approve-click through the typed
 * `contact_canonical` card (spec D5 — never auto-canonicalize), which ships in
 * Phase 5. A panel that could mint the edge here would route around that gate.
 */
export function ContactIdentitiesPanel({
  canonical,
  currentId,
}: {
  canonical?: ContactCanonical | null;
  currentId: string;
}) {
  const drawer = useEntityDrawerOptional();
  if (!canonical) return null;

  const { identities, is_master, master_id, master_name } = canonical;

  // A lone master with no subs is the overwhelmingly common case (1743 of 1743
  // masters carry zero live subs today). Rendering a one-chip "family" would be
  // noise on every contact, so the panel only appears when there is a real
  // relationship to show.
  if (identities.length <= 1 && is_master) return null;

  const open = (id: string) => drawer?.openEntity("contacts", id);

  return (
    <section className="drawer-section">
      <h3>Identities</h3>

      {!is_master ? (
        <p className="identities-backpointer">
          This is an alternate identity of{" "}
          <button
            type="button"
            className="linkish"
            onClick={() => open(master_id)}
          >
            {master_name || "its master contact"}
          </button>
          . Activity stays recorded against the address it actually reached; the
          master&apos;s record rolls all of it up.
        </p>
      ) : null}

      <div className="related-chips">
        {identities.map((identity) => {
          const isCurrent = identity.contact_id === currentId;
          // link_kind is null on the master by construction (spec D1's CHECK).
          const kindLabel = identity.is_master
            ? "master"
            : identity.link_kind === "alias_identity"
              ? "alias"
              : identity.link_kind === "merged"
                ? "merged"
                : (identity.link_kind ?? "sub");
          const label = identity.email || identity.full_name || identity.contact_id;

          if (isCurrent) {
            return (
              <span
                key={identity.contact_id}
                className="entity-chip"
                title="The contact currently open"
              >
                <span className="etype">{kindLabel}</span>
                <span>{label}</span>
              </span>
            );
          }

          return (
            <span
              key={identity.contact_id}
              className="entity-chip entity-chip-open"
              role="button"
              tabIndex={0}
              title="Open this identity in the side panel"
              onClick={() => open(identity.contact_id)}
              onKeyDown={(ev: React.KeyboardEvent) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  open(identity.contact_id);
                }
              }}
            >
              <span className="etype">{kindLabel}</span>
              <span>{label}</span>
            </span>
          );
        })}
      </div>
    </section>
  );
}
