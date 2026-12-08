"use client";
import { SENTIMENT_ORDER, type Sentiment } from "@/lib/types";
import { fmt, label } from "@/lib/format";
import { useTooltip } from "./Tooltip";

const KNOWN = new Set(["positive", "negative", "neutral", "mixed"]);
export const sColor = (s: string) => (KNOWN.has(s) ? `var(--s-${s})` : "var(--muted)");

/** Color + text label together — sentiment is never conveyed by color alone. */
export function SentimentBadge({ sentiment, confidence }: { sentiment: string | null; confidence?: number | null }) {
  if (!sentiment) return <span className="badge">Pending</span>;
  return (
    <span className="badge" title={confidence != null ? `Confidence ${Math.round(confidence * 100)}%` : undefined}>
      <span className="dot" style={{ background: sColor(sentiment) }} />
      {label(sentiment)}
      {confidence != null && confidence < 0.5 && <span className="muted">· low confidence</span>}
    </span>
  );
}

export function SentimentLegend({ counts }: { counts?: Partial<Record<Sentiment, number>> }) {
  return (
    <div className="legend">
      {SENTIMENT_ORDER.map((s) => (
        <span key={s}><i className="swatch" style={{ background: sColor(s) }} />{label(s)}{counts && <b className="tnum">&nbsp;{fmt(counts[s] ?? 0)}</b>}</span>
      ))}
    </div>
  );
}

type Counts = Record<Sentiment, number>;

/** Horizontal stacked bar (2px surface gaps between segments) with hover detail. */
export function StackBar({ counts, title, height = 14 }: { counts: Counts; title: string; height?: number }) {
  const { show, hide, node } = useTooltip();
  const total = SENTIMENT_ORDER.reduce((a, s) => a + (counts[s] ?? 0), 0);
  if (!total) return <div className="stackbar" style={{ height, background: "var(--surface-2)", borderRadius: 4 }} />;
  const tip = (
    <>
      <div className="t-title">{title}</div>
      {SENTIMENT_ORDER.map((s) => (
        <div className="t-row" key={s}><span><i className="swatch" style={{ background: sColor(s) }} /> {label(s)}</span>
          <b>{fmt(counts[s])} · {Math.round((counts[s] / total) * 100)}%</b></div>
      ))}
    </>
  );
  return (
    <>
      <div className="stackbar" style={{ height }} onMouseMove={(e) => show(e, tip)} onMouseLeave={hide}
        role="img" aria-label={`${title}: ${SENTIMENT_ORDER.map((s) => `${counts[s]} ${s}`).join(", ")}`}>
        {SENTIMENT_ORDER.filter((s) => counts[s] > 0).map((s) => (
          <div key={s} style={{ flex: counts[s], background: sColor(s) }} />
        ))}
      </div>
      {node}
    </>
  );
}
