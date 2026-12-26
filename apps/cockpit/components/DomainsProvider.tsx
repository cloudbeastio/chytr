"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { apiGet } from "@/lib/api/client";
import {
  activeDomainOptionsIn,
  activeDomainsIn,
  allDomainOptionsIn,
  domainByCode,
  domainColorIn,
  domainInitialIn,
  domainLabelIn,
  sortDomains,
  type DomainRow,
} from "@/lib/domains";

export type DomainsContextValue = {
  /** Whole catalog (archived included), ordered by sort_order, code. */
  domains: DomainRow[];
  byCode: Map<string, DomainRow>;
  /** Non-archived only. */
  active: DomainRow[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Bound helpers (catalog pre-applied). */
  domainColor: (code: string | null | undefined) => string;
  domainLabel: (code: string | null | undefined) => string;
  domainInitial: (code: string | null | undefined) => string;
  /** Create/edit picker: active ∪ {current}. */
  activeDomainOptions: (currentValue?: string | null) => string[];
  /** Filter options: every domain incl. archived. */
  allDomainOptions: () => string[];
};

const DomainsContext = createContext<DomainsContextValue | null>(null);

/** Fetch the catalog once at shell mount; mutations call refresh(). */
export function DomainsProvider({ children }: { children: ReactNode }) {
  const [domains, setDomains] = useState<DomainRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await apiGet<{ items: DomainRow[] }>(
        "/cockpit/api/domains?archived=1",
      );
      setDomains(sortDomains(res.items ?? []));
      setError(null);
    } catch (e) {
      // Additive: a failed catalog fetch must never break the shell.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<DomainsContextValue>(
    () => ({
      domains,
      byCode: domainByCode(domains),
      active: activeDomainsIn(domains),
      loading,
      error,
      refresh,
      domainColor: (c) => domainColorIn(domains, c),
      domainLabel: (c) => domainLabelIn(domains, c),
      domainInitial: (c) => domainInitialIn(domains, c),
      activeDomainOptions: (cur) => activeDomainOptionsIn(domains, cur),
      allDomainOptions: () => allDomainOptionsIn(domains),
    }),
    [domains, loading, error, refresh],
  );

  return (
    <DomainsContext.Provider value={value}>{children}</DomainsContext.Provider>
  );
}

const EMPTY: DomainsContextValue = {
  domains: [],
  byCode: new Map(),
  active: [],
  loading: false,
  error: null,
  refresh: async () => {},
  domainColor: (c) => domainColorIn([], c),
  domainLabel: (c) => domainLabelIn([], c),
  domainInitial: (c) => domainInitialIn([], c),
  activeDomainOptions: (cur) => activeDomainOptionsIn([], cur),
  allDomainOptions: () => [],
};

/** Outside a provider (tests, isolated renders) returns an empty catalog. */
export function useDomains(): DomainsContextValue {
  return useContext(DomainsContext) ?? EMPTY;
}
