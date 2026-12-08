/** "r/SaaS " -> "saas". Subreddit names are case-insensitive on Reddit. */
export function normalizeSubreddit(input: string): string {
  return input.trim().replace(/^\/?r\//i, "").replace(/\/+$/, "").toLowerCase();
}

export function normalizeKeyword(input: string): string {
  return input.trim().replace(/\s+/g, " ");
}

export function isValidSubredditName(name: string): boolean {
  return /^[a-z0-9_]{2,21}$/.test(name);
}
