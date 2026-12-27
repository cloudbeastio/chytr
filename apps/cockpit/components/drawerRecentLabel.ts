"use client";

import { createContext, useContext } from "react";

/**
 * T####### — EntityDrawer hands its embedded bodies (TaskDrawer, …) a way to
 * report the loaded record's real name for Recent / Pinned. Labels come from
 * the record, not from scraping the drawer heading on a timer (a slow phone
 * load missed that single chance and the placeholder stuck).
 */
export const DrawerRecentLabelContext = createContext<((label: string) => void) | null>(null);

export function useDrawerRecentLabel(): ((label: string) => void) | null {
  return useContext(DrawerRecentLabelContext);
}
