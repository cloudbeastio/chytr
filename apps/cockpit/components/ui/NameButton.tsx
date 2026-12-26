"use client";

import type { MouseEvent, ReactNode } from "react";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { useGooseFlag } from "@/components/goose/useGooseFlags";

type Props = {
  children: ReactNode;
  onOpen: () => void;
  title?: string;
  /** Pass the row's record to show its Goose flag (New UI only, T####### §7.10). */
  record?: { table: string; id: string };
};

/** Name cell — always opens the shared entity drawer. */
export function NameButton({ children, onOpen, title, record }: Props) {
  // Flags are batched into one status call per list (useGooseFlags). With New
  // UI off, or with no `record`, nothing is fetched and the markup is today's.
  const goose = useGooseOptional();
  const gooseOn = Boolean(goose?.enabled);
  const flag = useGooseFlag(record?.table, record?.id, gooseOn && Boolean(record));

  let flagEl: ReactNode = null;
  if (gooseOn && flag) {
    const [cls, label] =
      flag.failed > 0
        ? ["goose-chip goose-chip-crit", "Goose thread failed"]
        : flag.needs_input > 0
          ? ["goose-chip goose-chip-warn", "Goose needs your input"]
          : flag.stalled > 0
            ? ["goose-chip goose-chip-warn", "Goose thread stalled"]
            : ["", ""];
    if (cls) {
      flagEl = (
        <span className={cls} title={label} aria-label={label} data-goose-flag>
          Goose
        </span>
      );
    }
  }

  function onClick(e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    onOpen();
  }
  const button = (
    <button type="button" className="tb-tname" title={title} onClick={onClick}>
      {children}
    </button>
  );
  if (!flagEl) return button;
  return (
    <>
      {button} {flagEl}
    </>
  );
}
