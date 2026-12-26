"use client";

import { useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityCreateModal } from "@/components/entity/EntityCreateModal";
import {
  QuickCreateModals,
  type QuickCreateMode,
} from "@/components/QuickCreate";
import { RelatedPanel } from "@/components/RelatedPanel";
import { apiSend } from "@/lib/api/client";
import type { EntityTable } from "@/lib/cbmainOps";

/**
 * EntityRelatedLists (T#######, design §4.2) — RETIRED as a layout.
 *
 * The Salesforce-style tab strip this file used to own is gone: `RelatedPanel`
 * now renders the same two blocks ("Belongs to" + the fixed grouped "Related"
 * sections) for every record type, reading the relation registry rather than
 * four hard-coded tab unions. The old tabs also routed tasks to `/tasks` and
 * comments to `/comments` — generic list pages, i.e. exactly the dead-end class
 * §2 counts.
 *
 * What survives is the one thing the panel does not do: the **create**
 * affordance. §4.2 keeps "New X" as a `+` on the host, so this is now a thin
 * wrapper — a create bar plus `<RelatedPanel>` — and it keeps the post-create
 * linking (campaign membership, a deal's `campaign_id`) that made "New
 * campaign" from an account actually land a link.
 */

/** Entity drawers that get the create bar above their related panel. */
export type RelatedListHost = "accounts" | "contacts" | "deals" | "campaigns";

export const RELATED_LIST_HOSTS: ReadonlySet<string> = new Set([
  "accounts",
  "contacts",
  "deals",
  "campaigns",
]);

type CreateDef = {
  key: string;
  /** Short button label — rendered after the `+`. */
  label: string;
  title: string;
  createTable: EntityTable | null;
  quickCreate: QuickCreateMode;
};

const CREATE: Record<string, CreateDef> = {
  accounts: {
    key: "accounts",
    label: "Account",
    title: "New account",
    createTable: "accounts",
    quickCreate: null,
  },
  contacts: {
    key: "contacts",
    label: "Contact",
    title: "New contact",
    createTable: "contacts",
    quickCreate: null,
  },
  deals: {
    key: "deals",
    label: "Deal",
    title: "New deal",
    createTable: "deals",
    quickCreate: null,
  },
  projects: {
    key: "projects",
    label: "Project",
    title: "New project",
    createTable: "projects",
    quickCreate: null,
  },
  campaigns: {
    key: "campaigns",
    label: "Campaign",
    title: "New campaign",
    createTable: "campaigns",
    quickCreate: null,
  },
  tasks: {
    key: "tasks",
    label: "Task",
    title: "New task",
    createTable: null,
    quickCreate: "task",
  },
  comments: {
    key: "comments",
    label: "Comment",
    title: "New comment",
    createTable: null,
    quickCreate: "comment",
  },
};

/** Same creatable set the tab strip offered, minus the view-only parent
 * account (never mint an employer from one of its own children). */
const CREATES_BY_HOST: Record<RelatedListHost, CreateDef[]> = {
  accounts: [
    CREATE.contacts,
    CREATE.deals,
    CREATE.projects,
    CREATE.campaigns,
    CREATE.tasks,
    CREATE.comments,
  ],
  contacts: [
    CREATE.deals,
    CREATE.projects,
    CREATE.campaigns,
    CREATE.tasks,
    CREATE.comments,
  ],
  deals: [
    CREATE.contacts,
    CREATE.campaigns,
    CREATE.projects,
    CREATE.tasks,
    CREATE.comments,
  ],
  campaigns: [
    CREATE.accounts,
    CREATE.contacts,
    CREATE.deals,
    CREATE.projects,
    CREATE.tasks,
    CREATE.comments,
  ],
};

const SINGULAR: Record<RelatedListHost, string> = {
  accounts: "account",
  contacts: "contact",
  deals: "deal",
  campaigns: "campaign",
};

export function EntityRelatedLists({
  userId,
  hostTable,
  hostId,
  hostName,
  hostSlug,
  accountSlug,
  dealSlug,
  onChanged,
}: {
  userId: string;
  hostTable: RelatedListHost;
  hostId: string;
  hostName: string | null;
  /** Host row's own slug (for member-link / display). */
  hostSlug: string | null;
  /** Employer/sold-to account slug — used to prefill child creates. */
  accountSlug: string | null;
  /** Deal slug — used when creating a project from a deal. */
  dealSlug: string | null;
  onChanged: () => void;
}) {
  const drawer = useEntityDrawerOptional();
  const creates = CREATES_BY_HOST[hostTable];
  const [createTable, setCreateTable] = useState<EntityTable | null>(null);
  const [quickMode, setQuickMode] = useState<QuickCreateMode>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  // No reset effect: the drawer keys this component on the host record, so a
  // swap remounts it and pending create state goes with it.

  const createDefaults = useMemo(() => {
    if (!createTable) return undefined;
    const fields: Record<string, string> = {};
    if (
      (createTable === "contacts" ||
        createTable === "deals" ||
        createTable === "projects") &&
      accountSlug
    ) {
      fields.account_id = accountSlug;
    }
    if (createTable === "projects" && dealSlug) {
      fields.deal_id = dealSlug;
    }
    if (
      (createTable === "projects" || createTable === "deals") &&
      hostTable === "campaigns" &&
      hostSlug
    ) {
      fields.campaign_id = hostSlug;
    }
    return Object.keys(fields).length ? fields : undefined;
  }, [createTable, accountSlug, dealSlug, hostTable, hostSlug]);

  /** Whether New needs a prefilled account/deal slug that we don't have. */
  function createBlocked(c: CreateDef): boolean {
    if (!c.createTable) return false;
    if (c.createTable === "campaigns" || c.createTable === "accounts") {
      return false;
    }
    if (c.createTable === "projects" && hostTable === "deals" && !dealSlug) {
      return true;
    }
    if (
      (c.createTable === "contacts" ||
        c.createTable === "deals" ||
        c.createTable === "projects") &&
      hostTable !== "campaigns" &&
      !accountSlug
    ) {
      return true;
    }
    // Campaign → new contact: account optional (full_name only required).
    return false;
  }

  return (
    <section className="drawer-section">
      <RelatedPanel table={hostTable} id={hostId}>
        <div className="related-list-head">
          <h3>Related</h3>
          <div className="drawer-toolbar-group related-create-bar">
            {creates.map((c) => {
              const blocked = createBlocked(c);
              return (
                <button
                  key={c.key}
                  type="button"
                  className="btn btn-ghost"
                  disabled={blocked}
                  title={
                    blocked
                      ? "Missing account/deal slug — can't pre-link a create"
                      : c.title
                  }
                  onClick={() => {
                    setLinkError(null);
                    if (c.quickCreate) {
                      setQuickMode(c.quickCreate);
                      return;
                    }
                    setCreateTable(c.createTable);
                  }}
                >
                  + {c.label}
                </button>
              );
            })}
          </div>
        </div>
        {linkError ? <div className="error">{linkError}</div> : null}
      </RelatedPanel>

      {createTable ? (
        <EntityCreateModal
          table={createTable}
          open
          defaults={createDefaults}
          onClose={() => setCreateTable(null)}
          onCreated={async (result) => {
            setLinkError(null);
            try {
              // Account → new campaign: membership is the link (no account FK).
              if (
                hostTable === "accounts" &&
                createTable === "campaigns" &&
                result.id
              ) {
                await apiSend("/cockpit/api/campaign-members", "POST", {
                  campaign_id: result.id,
                  account_id: hostId,
                });
              }
              // Contact → new campaign: link contact as member.
              if (
                hostTable === "contacts" &&
                createTable === "campaigns" &&
                result.id
              ) {
                await apiSend("/cockpit/api/campaign-members", "POST", {
                  campaign_id: result.id,
                  contact_id: hostId,
                });
              }
              // Campaign → new account/contact: link as member.
              if (
                hostTable === "campaigns" &&
                (createTable === "accounts" || createTable === "contacts") &&
                result.id
              ) {
                await apiSend("/cockpit/api/campaign-members", "POST", {
                  campaign_id: hostId,
                  ...(createTable === "accounts"
                    ? { account_id: result.id }
                    : { contact_id: result.id }),
                });
              }
              // Deal → new campaign: set deals.campaign_id (FK on the deal).
              if (
                hostTable === "deals" &&
                createTable === "campaigns" &&
                result.id
              ) {
                await apiSend(`/cockpit/api/entities/deals/${hostId}`, "PATCH", {
                  fields: { campaign_id: result.id },
                });
              }
            } catch (e) {
              setLinkError(
                e instanceof Error
                  ? `Created, but linking failed: ${e.message}`
                  : "Created, but linking failed",
              );
            }
            setCreateTable(null);
            onChanged();
            if (result.id) {
              drawer?.openEntity(createTable, result.id);
            }
          }}
        />
      ) : null}

      <QuickCreateModals
        userId={userId}
        mode={quickMode}
        related={{
          type: SINGULAR[hostTable],
          id: hostId,
          label: hostName || undefined,
        }}
        defaultDomain="shared"
        onClose={() => {
          setQuickMode(null);
          onChanged();
        }}
      />
    </section>
  );
}
