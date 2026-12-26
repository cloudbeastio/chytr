"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  HOME_VISIT_USER_PREF_KEY,
  nextHomeVisit,
} from "@/lib/homeVisit";

/**
 * Records a successful Home brief render in user_metadata (session gap aware).
 * Uses auth.updateUser for the pref only (same path as AppShell New UI / theme toggles), not table writes.
 */
export function HomeVisitMarker() {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sb = createClient();
        const {
          data: { user },
        } = await sb.auth.getUser();
        if (!user || cancelled) return;
        const meta = user.user_metadata as Record<string, unknown> | undefined;
        const raw = meta?.[HOME_VISIT_USER_PREF_KEY];
        const nowIso = new Date().toISOString();
        const next = nextHomeVisit(raw, nowIso);
        if (!next) return;
        await sb.auth.updateUser({
          data: { [HOME_VISIT_USER_PREF_KEY]: next },
        });
      } catch {
        /* swallow — must not break Home */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}