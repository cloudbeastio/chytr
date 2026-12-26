"use client";

import {
  createContext,
  useContext,
  type ReactNode,
} from "react";

const TaskFirstContext = createContext(false);

/** Server-resolved task-first switch (T####### §4.2). Off = legacy task UI. */
export function TaskFirstProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return (
    <TaskFirstContext.Provider value={enabled}>{children}</TaskFirstContext.Provider>
  );
}

export function useTaskFirst(): boolean {
  return useContext(TaskFirstContext);
}