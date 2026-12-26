/**
 * Which project drawer body to mount when task-first layout is on (B2, §4.4).
 * Pure — importable from node tests (relative .ts path).
 */

export type DeskDrawerPanelKind = "role" | "client" | "shared";

export type DeskDrawerPanelChoice = DeskDrawerPanelKind | "legacy";

export function deskDrawerPanelChoice(
  projectType: string | null | undefined,
  taskFirst: boolean,
): DeskDrawerPanelChoice {
  if (!taskFirst) return "legacy";
  if (projectType === "role") return "role";
  if (projectType === "client") return "client";
  return "shared";
}