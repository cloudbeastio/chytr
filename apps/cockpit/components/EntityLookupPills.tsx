"use client";

import type { KeyboardEvent } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import {
  buildEntityLookups,
  type EntityLookup,
} from "@/lib/entityLookups";

/**
 * Clickable pills for an entity's primary FK lookups (account, campaign,
 * party roles, …). Opens the linked record on the EntityDrawer stack so
 * ← Back returns here — same navigation model as task linked-entity rows.
 */
export function EntityLookupPills({
  recordTable,
  record,
}: {
  recordTable: string;
  record: Record<string, unknown>;
}) {
  const drawer = useEntityDrawerOptional();
  const lookups = buildEntityLookups(recordTable, record);
  if (!lookups.length) return null;

  return (
    <section className="drawer-section">
      <h3>Lookups</h3>
      <div className="related-chips">
        {lookups.map((l, i) => (
          <LookupPill key={`${l.label}:${l.id}:${i}`} lookup={l} drawer={drawer} />
        ))}
      </div>
    </section>
  );
}

function LookupPill({
  lookup,
  drawer,
}: {
  lookup: EntityLookup;
  drawer: ReturnType<typeof useEntityDrawerOptional>;
}) {
  const canOpen = Boolean(drawer && lookup.id);
  const open = () => drawer?.openEntity(lookup.table, lookup.id);

  if (!canOpen) {
    return (
      <span className="entity-chip">
        <span className="etype">{lookup.label}</span>
        <span>{lookup.name}</span>
      </span>
    );
  }

  return (
    <span
      className="entity-chip entity-chip-open"
      role="button"
      tabIndex={0}
      title={`Open ${lookup.label}`}
      onClick={open}
      onKeyDown={(ev: KeyboardEvent) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      }}
    >
      <span className="etype">{lookup.label}</span>
      <span>{lookup.name}</span>
    </span>
  );
}
