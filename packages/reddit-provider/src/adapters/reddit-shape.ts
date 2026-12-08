/**
 * Tolerant normalizers for Reddit-shaped JSON.
 *
 * Most RapidAPI Reddit wrappers either pass through Reddit's native listing
 * format (`data.children[].data`) or rename a few fields. Rather than hard-coding
 * one wrapper's response shape, these functions walk the response and pick out
 * post/comment-like objects using the common field names. Once the exact
 * provider is confirmed, tighten these mappings with contract tests (§16.4).
 */
import type { PostMedia, ProviderComment, ProviderPost } from "../types.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function pick<T = unknown>(o: Obj, ...keys: string[]): T | undefined {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k] as T;
  return undefined;
}

const stripPrefix = (id: string) => id.replace(/^t[1-6]_/, "");

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function parseDate(v: unknown): Date | null {
  if (v === undefined || v === null || v === "") return null;
  const n = num(v);
  if (n !== null) {
    // seconds (Reddit created_utc) vs milliseconds
    const d = new Date(n < 1e12 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === "string") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function toPermalink(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  if (v.startsWith("http")) return v;
  if (v.startsWith("/r/")) return `https://www.reddit.com${v}`;
  return null;
}

/** Reddit HTML-escapes preview URLs (&amp;). */
const decode = (u: string) => u.replace(/&amp;/g, "&");
const isHttp = (v: unknown): v is string => typeof v === "string" && /^https?:\/\//.test(v);
const IMAGE_RE = /\.(jpe?g|png|gif|webp)(\?|$)/i;

function firstUrl(v: unknown): string | null {
  if (isHttp(v)) return decode(v);
  if (isObj(v)) {
    for (const k of ["fallback_url", "url", "u", "source", "hls_url", "dash_url"]) {
      const inner = firstUrl(v[k]);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * Normalise post media from both shapes:
 *  - redditapis.com: link_url, is_video + video, is_gallery + gallery_images
 *  - native Reddit:  url_overridden_by_dest, post_hint, preview.images, is_gallery + media_metadata, secure_media.reddit_video
 */
export function extractMedia(o: Obj): PostMedia | null {
  const thumbRaw = o.thumbnail;
  const thumbnail = isHttp(thumbRaw) ? decode(thumbRaw) : null;

  // Gallery
  if (o.is_gallery === true) {
    let images: string[] = [];
    if (Array.isArray(o.gallery_images)) images = o.gallery_images.map(firstUrl).filter((x): x is string => !!x);
    if (!images.length && isObj(o.media_metadata)) {
      const order = isObj(o.gallery_data) && Array.isArray((o.gallery_data as Obj).items)
        ? ((o.gallery_data as Obj).items as Obj[]).map((i) => String(i.media_id)) : Object.keys(o.media_metadata);
      images = order.map((id) => firstUrl(((o.media_metadata as Obj)[id] as Obj | undefined)?.s)).filter((x): x is string => !!x);
    }
    if (images.length) return { type: "gallery", url: images[0]!, images: images.slice(0, 20), thumbnail };
  }

  // Video
  const redditVideo = (isObj(o.secure_media) && (o.secure_media as Obj).reddit_video) || (isObj(o.media) && (o.media as Obj).reddit_video);
  if (o.is_video === true || redditVideo) {
    const url = firstUrl(o.video) ?? firstUrl(redditVideo);
    const poster = previewImage(o) ?? thumbnail;
    // v.redd.it/<id> also serves unsigned DASH renditions (video track only) that do not expire.
    const vid = [o.link_url, o.url_overridden_by_dest, o.url].filter(isHttp).map((u) => /v\.redd\.it\/([a-z0-9]+)/i.exec(u)?.[1]).find(Boolean);
    const sources = [url, ...(vid ? ["720", "480", "360", "240"].map((r) => `https://v.redd.it/${vid}/DASH_${r}.mp4`) : [])]
      .filter((x): x is string => !!x);
    return { type: "video", url, thumbnail: poster, images: poster ? [poster] : [], sources };
  }

  // Single image (direct link or preview)
  const link = [o.link_url, o.url_overridden_by_dest, o.url].find(isHttp) as string | undefined;
  if (link && (IMAGE_RE.test(link) || /i\.redd\.it|i\.imgur\.com/.test(link) || o.post_hint === "image")) {
    return { type: "image", url: decode(link), images: [decode(link)], thumbnail };
  }

  // External link (not a link back to the Reddit thread itself)
  if (link && o.is_self !== true && !/reddit\.com\/r\/[^/]+\/comments\//.test(link) && !/^https?:\/\/(www\.)?reddit\.com\/?$/.test(link)) {
    let domain: string | null = null;
    try { domain = new URL(link).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
    const preview = previewImage(o) ?? thumbnail;
    return { type: "link", url: decode(link), domain, thumbnail: preview, images: preview ? [preview] : [] };
  }
  return null;
}

function previewImage(o: Obj): string | null {
  const imgs = isObj(o.preview) ? (o.preview as Obj).images : undefined;
  return Array.isArray(imgs) && imgs[0] ? firstUrl((imgs[0] as Obj).source) : null;
}

/** Normalise community objects from redditapis (`icon`) or native Reddit (`icon_img`, `community_icon`, `display_name`). */
export function extractCommunities(json: unknown): import("../types.js").Community[] {
  const list = isObj(json) && Array.isArray(json.communities) ? json.communities
    : isObj(json) && isObj(json.data) && Array.isArray((json.data as Obj).children) ? (json.data as Obj).children as unknown[] : [];
  const out: import("../types.js").Community[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const o = unwrap(raw);
    const name = pick<string>(o, "name", "display_name");
    if (typeof name !== "string" || name.startsWith("t5_")) continue;
    const icon = [o.icon, o.icon_img, o.community_icon].find(isHttp) as string | undefined;
    out.push({
      name: name.replace(/^r\//i, ""),
      title: (pick<string>(o, "title") as string | undefined) ?? null,
      publicDescription: (pick<string>(o, "public_description") as string | undefined) ?? null,
      subscribers: num(o.subscribers),
      weeklyVisitors: num(o.weekly_visitors),
      iconUrl: icon ? decode(icon) : null,
      type: (pick<string>(o, "subreddit_type") as string | undefined) ?? null,
      over18: typeof o.over_18 === "boolean" ? o.over_18 : typeof o.over18 === "boolean" ? o.over18 : null,
      createdAt: parseDate(pick(o, "created_utc", "created")),
    });
  }
  return out;
}

function unwrap(o: Obj): Obj {
  // Reddit "Thing" wrapper: { kind: "t3", data: {...} }
  if (typeof o.kind === "string" && isObj(o.data)) return o.data;
  return o;
}

function asPost(raw: Obj): ProviderPost | null {
  const o = unwrap(raw);
  const title = pick<string>(o, "title");
  const idRaw = pick<string | number>(o, "id", "postId", "post_id", "name");
  if (typeof title !== "string" || idRaw === undefined) return null;
  const subredditRaw = pick<string>(o, "subreddit", "subredditName", "subreddit_name", "subreddit_name_prefixed", "community");
  const subreddit = typeof subredditRaw === "string" ? subredditRaw.replace(/^r\//i, "").toLowerCase() : "unknown";
  const postedAt = parseDate(pick(o, "created_utc", "createdUtc", "created", "createdAt", "created_at", "timestamp"));
  if (!postedAt) return null;
  return {
    providerPostId: stripPrefix(String(idRaw)),
    subreddit,
    title,
    body: (pick<string>(o, "selftext", "body", "text", "content") as string | undefined) ?? null,
    permalink: toPermalink(pick(o, "permalink", "postUrl", "post_url", "url")),
    author: (pick<string>(o, "author", "authorName", "username") as string | undefined) ?? null,
    score: num(pick(o, "score", "ups", "upvotes", "upVotes")),
    upvoteRatio: num(pick(o, "upvote_ratio", "upvoteRatio")),
    commentCount: num(pick(o, "num_comments", "numComments", "commentCount", "comments_count", "commentsCount"))
      ?? (typeof o.comments === "number" ? o.comments : null), // redditapis.com uses `comments` for the count
    postedAt,
    media: extractMedia(o),
  };
}

/** Walk any JSON value and return unique post-like objects. */
export function extractPosts(json: unknown): ProviderPost[] {
  const out = new Map<string, ProviderPost>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 12) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObj(v)) return;
    const post = asPost(v);
    if (post) {
      if (!out.has(post.providerPostId)) out.set(post.providerPostId, post);
      return;
    }
    for (const child of Object.values(v)) walk(child, depth + 1);
  };
  walk(json, 0);
  return [...out.values()];
}

function asComment(raw: Obj, postId: string, parentId: string | null, depth: number): ProviderComment | null {
  const o = unwrap(raw);
  if (raw.kind === "more" || o.kind === "more") return null;
  const body = pick<string>(o, "body", "text", "content");
  const idRaw = pick<string | number>(o, "id", "commentId", "comment_id", "name");
  if (typeof body !== "string" || idRaw === undefined || typeof o.title === "string") return null;
  const postedAt = parseDate(pick(o, "created_utc", "createdUtc", "created", "createdAt", "created_at", "timestamp"));
  if (!postedAt) return null;
  const parentRaw = pick<string>(o, "parent_id", "parentId");
  const author = (pick<string>(o, "author", "authorName", "username") as string | undefined) ?? null;
  const deleted = body === "[deleted]" || body === "[removed]";
  return {
    providerCommentId: stripPrefix(String(idRaw)),
    providerPostId: postId,
    parentProviderId: parentRaw ? stripPrefix(parentRaw) : parentId,
    depth: num(o.depth) ?? depth,
    body: deleted ? null : body,
    author: author === "[deleted]" ? null : author,
    score: num(pick(o, "score", "ups", "upvotes")),
    postedAt,
    deleted,
    permalink: toPermalink(o.permalink),
  };
}

/** Walk a thread response and flatten nested replies, preserving parent ids. */
export function extractComments(json: unknown, postId: string, limit: number): { comments: ProviderComment[]; truncated: boolean } {
  const out = new Map<string, ProviderComment>();
  let truncated = false;
  const walk = (v: unknown, parentId: string | null, depth: number, guard: number) => {
    if (guard > 40) return;
    if (out.size >= limit) { truncated = true; return; }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, parentId, depth, guard + 1));
    if (!isObj(v)) return;
    if (v.kind === "more") { truncated = true; return; }
    const c = asComment(v, postId, parentId, depth);
    if (c) {
      if (!out.has(c.providerCommentId)) out.set(c.providerCommentId, c);
      const inner = unwrap(v);
      for (const key of ["replies", "children", "comments"]) {
        if (inner[key] !== undefined) walk(inner[key], c.providerCommentId, depth + 1, guard + 1);
      }
      return;
    }
    for (const child of Object.values(v)) walk(child, parentId, depth, guard + 1);
  };
  walk(json, postId, 0, 0);
  return { comments: [...out.values()], truncated };
}

const CURSOR_KEYS = ["after", "cursor", "nextCursor", "next_cursor", "nextPageToken", "next_page_token", "pageToken", "next"];

export function extractCursor(json: unknown): string | null {
  const candidates: Obj[] = [];
  if (isObj(json)) {
    candidates.push(json);
    for (const key of ["data", "meta", "pagination", "paging"]) if (isObj(json[key])) candidates.push(json[key] as Obj);
  }
  for (const c of candidates) {
    for (const k of CURSOR_KEYS) {
      const v = c[k];
      if (typeof v === "string" && v.length > 0 && !v.startsWith("http")) return v;
    }
  }
  return null;
}
