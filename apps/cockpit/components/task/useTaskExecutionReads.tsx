"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchTaskExecutionDetail,
  fetchTaskHistoryPage,
} from "@/lib/execution/fetchTaskExecution";
import type { ExecDetail, HistoryItem } from "@/lib/execution/types";

export type TaskExecutionTabId = "overview" | "activity" | "details";

export function useTaskExecutionReads(taskId: string | null, refreshKey = 0) {
  const [detail, setDetail] = useState<ExecDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [historyComplete, setHistoryComplete] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyCursor, setHistoryCursor] = useState<{
    before_at: string;
    before_id: string;
  } | null>(null);

  const loadDetail = useCallback(async (id: string, silent = false) => {
    if (!silent) setDetailLoading(true);
    setDetailError(null);
    try {
      const d = await fetchTaskExecutionDetail(id);
      setDetail(d);
      if (!d) setDetailError("Execution summary not available");
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : String(e));
      setDetail(null);
    } finally {
      if (!silent) setDetailLoading(false);
    }
  }, []);

  const loadHistoryFirst = useCallback(async (id: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const page = await fetchTaskHistoryPage(id, null);
      if (!page) {
        setHistoryError("Activity history not available");
        setHistoryItems([]);
        setHistoryComplete(true);
        setHistoryCursor(null);
        return;
      }
      setHistoryItems(page.items);
      setHistoryComplete(page.complete);
      setHistoryCursor(page.next_cursor);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : String(e));
      setHistoryItems([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadMoreHistory = useCallback(async () => {
    if (!taskId || !historyCursor || historyLoading) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const page = await fetchTaskHistoryPage(taskId, historyCursor);
      if (!page) return;
      setHistoryItems((prev) => [...prev, ...page.items]);
      setHistoryComplete(page.complete);
      setHistoryCursor(page.next_cursor);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : String(e));
    } finally {
      setHistoryLoading(false);
    }
  }, [taskId, historyCursor, historyLoading]);

  useEffect(() => {
    if (!taskId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refetch execution read model
    void loadDetail(taskId);
    void loadHistoryFirst(taskId);
  }, [taskId, refreshKey, loadDetail, loadHistoryFirst]);

  const refresh = useCallback(() => {
    if (!taskId) return;
    void loadDetail(taskId, true);
    void loadHistoryFirst(taskId);
  }, [taskId, loadDetail, loadHistoryFirst]);

  return {
    detail,
    detailLoading,
    detailError,
    historyItems,
    historyComplete,
    historyLoading,
    historyError,
    historyCursor,
    loadMoreHistory,
    refresh,
  };
}