"use client";

import { useRouter } from "next/navigation";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

/** `labelColor`: in-segment value label color (stacked charts); pick one with >=4.5:1 against `color`. */
export type BarSeries = { key: string; label: string; color: string; labelColor?: string };

/** Vertical space reserved for the top legend (fits two wrapped rows at 390px). */
const LEGEND_RESERVE = 44;
type Row = Record<string, string | number | null>;

/**
 * Shared bar chart for the dash. `layout="horizontal"` draws sideways bars with
 * category labels on the left (desks, runtimes); `"vertical"` draws columns
 * (daily/weekly series). Every bar/segment click-throughs to `hrefFor(row, seriesKey)`.
 */
export function BarChartCard({
  title,
  data,
  labelKey,
  series,
  layout = "horizontal",
  stacked = false,
  hrefFor,
  onOpen,
  empty = "No data.",
  height,
  footerHref,
  footerLabel,
}: {
  title: string;
  data: Row[];
  labelKey: string;
  series: BarSeries[];
  layout?: "horizontal" | "vertical";
  stacked?: boolean;
  hrefFor?: (row: Row, seriesKey: string) => string | null;
  /** Opens the shared entity drawer. When it returns true, the href is skipped. */
  onOpen?: (row: Row, seriesKey: string) => boolean;
  empty?: string;
  height?: number;
  footerHref?: string;
  footerLabel?: string;
}) {
  const router = useRouter();
  const sideways = layout === "horizontal";
  const showLegend = series.length > 1;
  const h = (height ?? (sideways ? Math.max(160, data.length * 30 + 50) : 220)) + (showLegend ? LEGEND_RESERVE : 0);
  const go = (row: Row, key: string) => {
    if (onOpen?.(row, key)) return;
    const href = hrefFor?.(row, key);
    if (href) router.push(href);
  };
  return (
    <div className="dash-chart-card">
      <div className="dash-chart-head">
        <h3>{title}</h3>
        {footerHref ? (
          <a className="muted" href={footerHref}>
            {footerLabel ?? "Open →"}
          </a>
        ) : null}
      </div>
      {data.length === 0 ? (
        <p className="muted dash-empty">{empty}</p>
      ) : (
        <ResponsiveContainer width="100%" height={h}>
          <BarChart
            data={data}
            layout={sideways ? "vertical" : "horizontal"}
            margin={{ top: 4, right: 16, bottom: 4, left: sideways ? 8 : 0 }}
          >
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" horizontal={!sideways} vertical={sideways} />
            {sideways ? (
              <>
                <XAxis type="number" allowDecimals={false} stroke="var(--muted)" fontSize={11} />
                <YAxis type="category" dataKey={labelKey} width={120} stroke="var(--muted)" fontSize={11} interval={0} />
              </>
            ) : (
              <>
                <XAxis dataKey={labelKey} stroke="var(--muted)" fontSize={11} />
                <YAxis allowDecimals={false} stroke="var(--muted)" fontSize={11} width={32} />
              </>
            )}
            <Tooltip
              cursor={{ fill: "var(--accent-dim)" }}
              contentStyle={{ background: "var(--panel, #12201a)", border: "1px solid var(--border)", fontSize: 12 }}
            />
            {showLegend ? (
              <Legend
                verticalAlign="top"
                align="left"
                height={LEGEND_RESERVE}
                wrapperStyle={{ fontSize: 11, paddingBottom: 8 }}
                formatter={(value: string) => <span style={{ color: "var(--ink)" }}>{value}</span>}
              />
            ) : null}
            {series.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label}
                fill={s.color}
                stackId={stacked ? "a" : undefined}
                cursor={hrefFor || onOpen ? "pointer" : undefined}
                onClick={(d: unknown) => go(((d as { payload?: Row }).payload ?? d) as Row, s.key)}
                radius={stacked ? 0 : 2}
              >
                {stacked && s.labelColor ? (
                  <LabelList
                    dataKey={s.key}
                    position="center"
                    fill={s.labelColor}
                    fontSize={11}
                    fontWeight={600}
                    formatter={(v: unknown) => (typeof v === "number" && v > 0 ? v : "")}
                  />
                ) : null}
              </Bar>
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}

export function StackedBarCard(props: Omit<Parameters<typeof BarChartCard>[0], "stacked">) {
  return <BarChartCard {...props} stacked />;
}
