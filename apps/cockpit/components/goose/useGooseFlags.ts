"use client";

// Batched Goose record flags (T#######, design §7.10): list name cells and the
// drawer Chat badge ask for many records; one status call answers them.

import { useEffect, useMemo, useState } from "react";
import { fetchStatus } from "@/lib/goose/client";
import type { GooseRecordFlag } from "@/lib/goose/contracts";

const TTL_MS = 20_000;
const BATCH_MS = 50;
const CHUNK = 100;

const cache = new Map<string, { flag: GooseRecordFlag; at: number }>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

function notify(): void {
  for (const l of [...listeners]) l();
}

function zeroFlag(key: string): GooseRecordFlag {
  const i = key.indexOf(":");
  return {
    table: key.slice(0, i),
    id: key.slice(i + 1),
    needs_input: 0,
    failed: 0,
    stalled: 0,
    proposals_open: 0,
  };
}

async function flush(): Promise<void> {
  timer = null;
  const keys = [...pending];
  pending.clear();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    try {
      const { flags } = await fetchStatus(chunk);
      const now = Date.now();
      const seen = new Set<string>();
      for (const f of flags) {
        const k = `${f.table}:${f.id}`;
        seen.add(k);
        cache.set(k, { flag: f, at: now });
      }
      for (const k of chunk) if (!seen.has(k)) cache.set(k, { flag: zeroFlag(k), at: now });
    } catch {
      // Hold a zero flag for one TTL so a failing route is not retried in a
      // tight loop (listeners re-request after every batch).
      const now = Date.now();
      for (const k of chunk) cache.set(k, { flag: cache.get(k)?.flag ?? zeroFlag(k), at: now });
    }
  }
  notify();
}

function request(keys: string[]): void {
  const now = Date.now();
  let queued = false;
  for (const k of keys) {
    const hit = cache.get(k);
    if (hit && now - hit.at < TTL_MS) continue;
    pending.add(k);
    queued = true;
  }
  if (queued && timer === null) timer = setTimeout(() => void flush(), BATCH_MS);
}

/** Drop cached flags (all when omitted); mounted hooks refetch. */
export function invalidateGooseFlags(keys?: string[]): void {
  if (keys) for (const k of keys) cache.delete(k);
  else cache.clear();
  notify();
}

/** The number on the drawer Chat badge: needs-input threads + open proposals. */
export function flagCount(f: GooseRecordFlag | null | undefined): number {
  return f ? f.needs_input + f.proposals_open : 0;
}

/** Flags keyed "table:id". Records with nothing waiting return a zero flag. */
export function useGooseFlags(
  records: { table: string; id: string }[],
  enabled = true,
): Map<string, GooseRecordFlag> {
  const keyString = useMemo(
    () => [...new Set(records.map((r) => `${r.table}:${r.id}`))].sort().join(","),
    [records],
  );
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled || !keyString) return;
    const keys = keyString.split(",");
    const listener = () => {
      setTick((t) => t + 1);
      request(keys);
    };
    listeners.add(listener);
    request(keys);
    return () => {
      listeners.delete(listener);
    };
  }, [enabled, keyString]);

  return useMemo(() => {
    const out = new Map<string, GooseRecordFlag>();
    if (!keyString) return out;
    for (const k of keyString.split(",")) {
      const hit = cache.get(k);
      if (hit) out.set(k, hit.flag);
    }
    return out;
    // `tick` re-reads the module cache after a batch lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyString, tick]);
}

export function useGooseFlag(
  table: string | null | undefined,
  id: string | null | undefined,
  enabled = true,
): GooseRecordFlag | null {
  const records = useMemo(() => (table && id ? [{ table, id }] : []), [table, id]);
  const map = useGooseFlags(records, enabled);
  return table && id ? (map.get(`${table}:${id}`) ?? null) : null;
}
