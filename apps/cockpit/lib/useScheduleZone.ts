"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type { AgentWakes } from "@/lib/agentWakes";

/** The time zone a self-hosted install reads its schedules in. Null on our own database, where crons are UTC. */
export function useScheduleZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    apiGet<AgentWakes>("/cockpit/api/agent-wakes")
      .then((w) => { if (live && w.managed) setZone(w.timezone); })
      .catch(() => { /* not an admin: keep the default label */ });
    return () => { live = false; };
  }, []);
  return zone;
}
