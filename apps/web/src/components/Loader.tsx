/** Shown while the first collection for a company is still running, instead of an empty state. */
export function CollectingLoader({ name, steps, title, footnote }: { name: string; steps?: string[]; title?: string; footnote?: string }) {
  const items = steps ?? [
    `Searching Reddit for posts that mention “${name}”`,
    "Finding matching communities",
    "Fetching comment threads",
  ];
  return (
    <div className="card loader-card" role="status" aria-live="polite">
      <span className="spinner" aria-hidden />
      <div>
        <div style={{ fontWeight: 600 }}>{title ?? `Collecting Reddit data for ${name}…`}</div>
        <ul className="muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{items.map((s) => <li key={s}>{s}</li>)}</ul>
        <div className="muted" style={{ marginTop: 6 }}>{footnote ?? "This usually takes 10–60 seconds. The page updates automatically."}</div>
      </div>
    </div>
  );
}
