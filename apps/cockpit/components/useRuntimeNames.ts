"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";

/**
 * T####### — id → name map of every agent runtime (disabled included, so an old comment
 * by a since-disabled runtime still shows its name). Used for actor stamps.
 * Pass `seed` when the parent already holds a runtime list; it is used until the fetch lands.
 */
export function useRuntimeNames(seed?: ReadonlyArray<{ id: string; name: string }>): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(
    () => new Map((seed ?? []).map((r) => [r.id, r.name])),
  );
  useEffect(() => {
    let cancelled = false;
    void apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes?all=1")
      .then((res) => {
        if (cancelled) return;
        setNames(new Map((res.runtimes || []).map((r) => [r.id, r.name])));
      })
      .catch(() => {
        /* labels fall back to "Runtime <id8>" — never block the panel */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return names;
}
