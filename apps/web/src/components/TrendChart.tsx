"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SENTIMENT_ORDER, type TrendPoint } from "@/lib/types";
import { day, fmt, label, monthLabel, signed } from "@/lib/format";
import { sColor } from "./Sentiment";
import { useTooltip } from "./Tooltip";

export type Interval = "day" | "week" | "month";
export interface Series { key: string; label: string; color: string }

export const SENTIMENT_SERIES: Series[] = SENTIMENT_ORDER.map((s) => ({ key: s, label: label(s), color: sColor(s) }));
export const ACTIVITY_SERIES: Series[] = [
  { key: "posts", label: "Posts", color: "var(--c-1)" },
  { key: "comments", label: "Comments", color: "var(--c-2)" },
];

function niceScale(v: number) {
  const raw = Math.max(1, v / 4);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => Math.max(1, m * pow)).find((s) => s >= raw) ?? pow * 10;
  const max = Math.max(step, Math.ceil(v / step) * step);
  return { max, ticks: Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step) };
}

/** UTC start of the bucket containing `d` — mirrors Postgres date_trunc (weeks start Monday). */
function bucketStart(d: Date, interval: Interval): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), interval === "month" ? 1 : d.getUTCDate()));
  if (interval === "week") x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x;
}
function nextBucket(d: Date, interval: Interval): Date {
  const x = new Date(d);
  if (interval === "month") x.setUTCMonth(x.getUTCMonth() + 1);
  else x.setUTCDate(x.getUTCDate() + (interval === "week" ? 7 : 1));
  return x;
}

type Row = TrendPoint & Record<string, number | string | null>;

/** Stacked bars per day/week/month for the given series; hover a column for detail. */
export function TrendChart({ data, from, to, interval = "day", series = SENTIMENT_SERIES, extra }: {
  data: TrendPoint[]; from: string; to: string; interval?: Interval; series?: Series[];
  extra?: (d: TrendPoint) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const { show, hide, node } = useTooltip();

  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e!.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);

  // Fill every bucket so gaps show as zero. For long ranges start at the first bucket with data.
  const byBucket = new Map(data.map((d) => [d.bucket.slice(0, 10), d]));
  const rows: Row[] = [];
  const firstData = data[0] ? new Date(data[0].bucket.slice(0, 10) + "T00:00:00Z") : null;
  const rangeStart = new Date(from);
  const startFrom = interval === "day" || !firstData || firstData < rangeStart ? rangeStart : firstData;
  const end = new Date(to);
  for (let d = bucketStart(startFrom, interval); d <= end && rows.length < 400; d = nextBucket(d, interval)) {
    const k = d.toISOString().slice(0, 10);
    rows.push((byBucket.get(k) ?? { bucket: k, positive: 0, negative: 0, neutral: 0, mixed: 0, posts: 0, comments: 0, total: 0, netSentiment: null }) as Row);
  }
  const val = (d: Row, key: string) => Number(d[key] ?? 0);
  const tickLabel = (k: string) => (interval === "month" ? monthLabel(k) : day(k));
  const title = (k: string) => (interval === "week" ? `Week of ${day(k)}` : interval === "month" ? monthLabel(k) : day(k));

  const H = 220, padL = 36, padR = 8, padT = 8, padB = 24;
  const innerW = width - padL - padR, innerH = H - padT - padB;
  const { max, ticks } = niceScale(Math.max(1, ...rows.map((d) => series.reduce((a, s) => a + val(d, s.key), 0))));
  const slot = innerW / Math.max(1, rows.length);
  const barW = Math.max(2, Math.min(28, slot * 0.7));
  const y = (v: number) => padT + innerH - (v / max) * innerH;
  const labelEvery = Math.ceil(rows.length / Math.max(2, Math.floor(innerW / 64)));

  const onMove = (e: React.MouseEvent<SVGRectElement>, i: number) => {
    const d = rows[i]!;
    setHover(i);
    show(e, (
      <>
        <div className="t-title">{title(d.bucket)}</div>
        {series.map((s) => (
          <div className="t-row" key={s.key}><span><i className="swatch" style={{ background: s.color }} /> {s.label}</span><b>{fmt(val(d, s.key))}</b></div>
        ))}
        {extra?.(d)}
      </>
    ));
  };

  return (
    <div ref={ref} style={{ width: "100%" }}>
      <svg width={width} height={H} role="img" aria-label={`${series.map((s) => s.label).join(", ")} per ${interval}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--axis)" : "var(--grid)"} strokeWidth={1} />
            <text x={padL - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--muted)" className="tnum">{t}</text>
          </g>
        ))}
        {rows.map((d, i) => {
          const cx = padL + slot * i + slot / 2;
          let acc = 0;
          const segs = series.filter((s) => val(d, s.key) > 0);
          return (
            <g key={d.bucket} opacity={hover === null || hover === i ? 1 : 0.55}>
              {segs.map((s, si) => {
                const v = val(d, s.key);
                const y0 = y(acc), y1 = y(acc + v);
                acc += v;
                const top = si === segs.length - 1;
                const h = Math.max(0, y0 - y1 - (top ? 0 : 2)); // 2px surface gap between stacked segments
                return top
                  ? <path key={s.key} fill={s.color} d={roundedTop(cx - barW / 2, y1, barW, h, Math.min(4, barW / 2, h))} />
                  : <rect key={s.key} x={cx - barW / 2} y={y1 + 2} width={barW} height={h} fill={s.color} />;
              })}
              {i % labelEvery === 0 && (
                <text x={cx} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--muted)">{tickLabel(d.bucket)}</text>
              )}
              <rect x={padL + slot * i} y={padT} width={slot} height={innerH} fill="transparent"
                onMouseMove={(e) => onMove(e, i)} onMouseLeave={() => { setHover(null); hide(); }} />
            </g>
          );
        })}
      </svg>
      {node}
    </div>
  );
}

/** Tooltip footer used by the sentiment chart. */
export const sentimentExtra = (d: TrendPoint) => (
  <>
    <div className="t-row" style={{ marginTop: 4 }}><span>Posts / comments</span><b>{d.posts} / {d.comments}</b></div>
    <div className="t-row"><span>Net sentiment</span><b>{signed(d.netSentiment)}</b></div>
  </>
);

export function SeriesLegend({ series }: { series: Series[] }) {
  return (
    <div className="legend">
      {series.map((s) => <span key={s.key}><i className="swatch" style={{ background: s.color }} />{s.label}</span>)}
    </div>
  );
}

function roundedTop(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}
