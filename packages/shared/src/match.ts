/**
 * Strict mention matching used when AI relevance is off. Reddit search is fuzzy
 * ("guardianlink" also returns "delink guardian" and "Guardian-linked firm"), so a
 * post is kept only if a term appears as whole word(s), ignoring spaces/punctuation/case:
 *   "guardianlink" matches "GuardianLink", "Guardian Link 3", "guardian-link", "guardianlink.io"
 *   but not "guardian-linked" or "delink guardian".
 */
const words = (text: string) => text.toLowerCase().normalize("NFKD").match(/[a-z0-9]+/g) ?? [];

export function compactTerm(term: string): string {
  return words(term.replace(/^\/?r\//i, "")).join("");
}

export function mentionsAny(text: string, terms: string[]): boolean {
  const targets = [...new Set(terms.map(compactTerm).filter((t) => t.length >= 2))];
  if (!targets.length) return true;
  const w = words(text);
  for (let i = 0; i < w.length; i++) {
    let joined = "";
    for (let j = i; j < Math.min(w.length, i + 6); j++) {
      joined += w[j];
      // plural forms count too: "curved displays" ~ "curved display"
      if (targets.includes(joined) || targets.includes(joined.replace(/(es|s)$/, ""))) return true;
      if (!targets.some((t) => t.startsWith(joined))) break;
    }
  }
  return false;
}
