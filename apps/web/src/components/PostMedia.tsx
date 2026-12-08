/* eslint-disable @next/next/no-img-element -- Reddit-hosted media; next/image would need a remote loader config */
import type { PostMedia as Media } from "@/lib/types";

/** Shows a post's image, gallery, video or external link. `compact` is used in lists. */
export function PostMedia({ media, compact = false, href }: { media: Media | null; compact?: boolean; href?: string | null }) {
  if (!media) return null;
  const maxH = compact ? 260 : 640;
  const img = (src: string, key?: string, h = maxH) => (
    <img key={key} src={src} alt="" loading="lazy" referrerPolicy="no-referrer"
      style={{ maxWidth: "100%", maxHeight: h, borderRadius: 8, display: "block", objectFit: "contain", background: "var(--surface-2)" }} />
  );

  if (media.type === "image" && media.url) return <div className="media">{img(media.url)}</div>;

  if (media.type === "gallery" && media.images?.length) {
    const shown = media.images.slice(0, compact ? 3 : 12);
    return (
      <div className="media gallery" style={{ gridTemplateColumns: `repeat(${Math.min(shown.length, compact ? 3 : 2)}, minmax(0, 1fr))` }}>
        {shown.map((u, i) => img(u, String(i), compact ? 180 : 420))}
        {media.images.length > shown.length && <span className="muted">+{media.images.length - shown.length} more images</span>}
      </div>
    );
  }

  if (media.type === "video") {
    const sources = media.sources?.length ? media.sources : media.url ? [media.url] : [];
    if (sources.length) {
      return (
        <div className="media">
          {/* The browser tries each source in order; signed URLs expire, plain v.redd.it renditions do not. */}
          <video poster={media.thumbnail ?? undefined} controls preload="metadata" playsInline
            style={{ maxWidth: "100%", maxHeight: maxH, borderRadius: 8, background: "#000" }}>
            {sources.map((s) => <source key={s} src={s} type="video/mp4" />)}
          </video>
          <div className="muted">Reddit-hosted video{href ? <> · <a href={href} target="_blank" rel="noopener noreferrer">watch on Reddit ↗</a></> : null}</div>
        </div>
      );
    }
    return (
      <div className="media">
        {media.thumbnail ? img(media.thumbnail) : null}
        <span className="chip">▶ Video{href ? <> · <a href={href} target="_blank" rel="noopener noreferrer">watch on Reddit ↗</a></> : null}</span>
      </div>
    );
  }

  if (media.type === "link" && media.url) {
    return (
      <a className="link-card" href={media.url} target="_blank" rel="noopener noreferrer">
        {media.thumbnail && <img src={media.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />}
        <span><b>{media.domain ?? "External link"}</b><span className="muted">{media.url.length > 80 ? `${media.url.slice(0, 80)}…` : media.url}</span></span>
      </a>
    );
  }
  return null;
}
