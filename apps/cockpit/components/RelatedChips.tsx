"use client";

import { EntityRef } from "@/components/EntityRef";
import { normalizeEntityTable, wikiUrl } from "@/lib/cbmainOps";
import type { RelatedChip } from "@/lib/types";

export type { RelatedChip };

/**
 * Related entity chips — a thin wrapper over `EntityRef` (T####### §4.1).
 *
 * The chip keeps its look (type label + name) and its two secondary targets
 * (the wiki page, an external URL), but the name itself is now an `EntityRef`:
 * a real `<a href={deepLinkPath(...)}>` that pushes the drawer on a plain
 * click and opens a tab on cmd/ctrl-click. Before this it was a `role="button"`
 * span, so "open in a new tab" did nothing.
 *
 * Degradation is `EntityRef`'s, not ours: a chip whose type has no drawer body
 * (a wiki-only brief or meeting, an `entity` placeholder) renders as plain text
 * plus the ↗ escape hatch, exactly as it did before.
 */

/** Types that only ever live in the wiki — no DB row to open in the drawer. */
const WIKI_ONLY = new Set(["brief", "meeting"]);

export function RelatedChips({ related }: { related?: RelatedChip[] | null }) {
  if (!related?.length) return null;

  return (
    <div className="related-chips">
      {related.map((e, i) => {
        const typ = String(e.type || "entity");
        const name = e.name || e.label || e.id || typ;
        const key = `${typ}:${e.id || e.wiki_path}:${i}`;
        const wiki = wikiUrl(e.wiki_path);
        // Singular chip types (`account`) resolve to their drawer table;
        // anything else (a NON_ENTITY table like `tasks`, or an unknown type)
        // is passed through and EntityRef decides whether it can open.
        const table = WIKI_ONLY.has(typ)
          ? typ
          : normalizeEntityTable(typ) || typ;
        const external = wiki || e.href || null;
        const linkish = Boolean(external || (!WIKI_ONLY.has(typ) && e.id));

        return (
          <span
            key={key}
            className={linkish ? "entity-chip entity-chip-open" : "entity-chip"}
          >
            <span className="etype">{typ.replace(/_/g, " ")}</span>
            <EntityRef
              table={table}
              id={WIKI_ONLY.has(typ) ? null : e.id ?? null}
              label={name}
              externalHref={external}
              externalTitle={wiki ? "Open wiki page" : "Open external link"}
              noGlyph
            />
          </span>
        );
      })}
    </div>
  );
}
