"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";

/**
 * Render an account id as its NAME (2026-08-09, task dce44e94).
 *
 * The project drawer's read view gained the two party fields, and
 * `cockpit_project_detail` returns the raw `projects` row — so it carries
 * `end_customer_account_id` / `bill_to_account_id` as uuids with no joined
 * label. The alternative was widening that 200-line RPC to join `accounts`
 * twice more; this resolves the label client-side through the route the account
 * pickers already use, and needs no migration.
 *
 * A failed lookup falls back to the raw id rather than rendering blank. Blank
 * would read as "no end customer", which is a materially different claim from
 * "there is one and its name did not load" — under the party model an absent
 * value positively asserts "same as sold-to".
 */
export function AccountName({ id }: { id: string }) {
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{ accounts: { id: string; name: string | null }[] }>(
          `/cockpit/api/accounts/search?ids=${encodeURIComponent(id)}`,
        );
        if (!cancelled) setName(res.accounts?.[0]?.name ?? null);
      } catch {
        if (!cancelled) setName(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  return <>{name ?? id}</>;
}
