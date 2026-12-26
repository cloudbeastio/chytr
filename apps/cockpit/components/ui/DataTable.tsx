"use client";

import type { ReactNode } from "react";

export type DataTableColumn = {
  key: string;
  label: ReactNode;
  align?: "left" | "right";
};

type Props = {
  columns: DataTableColumn[];
  empty?: ReactNode;
  children?: ReactNode;
};

/** Shared Cockpit scan table — filters stay above; this is the grid only. */
export function DataTable({ columns, empty, children }: Props) {
  if (!children) {
    return <div className="empty">{empty ?? "No rows."}</div>;
  }
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                style={col.align === "right" ? { textAlign: "right" } : undefined}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
