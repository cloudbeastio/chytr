"use client";

export type ViewToggleOption<T extends string> = {
  id: T;
  label: string;
};

type Props<T extends string> = {
  value: T;
  onChange: (next: T) => void;
  options: Array<ViewToggleOption<T>>;
  label?: string;
};

/** Board / table (or any two-view) switch. Lives with the filters, not in-row. */
export function ViewToggle<T extends string>({
  value,
  onChange,
  options,
  label = "View",
}: Props<T>) {
  return (
    <div className="view-toggle" role="tablist" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          role="tab"
          aria-selected={value === opt.id}
          className={value === opt.id ? "active" : undefined}
          onClick={() => onChange(opt.id)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
