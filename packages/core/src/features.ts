import { db } from "@rci/database";
import { mentionsAny } from "@rci/shared";

/** Comments taken from a thread *about* a feature even when they don't name it ("it looks awful"). */
const MAX_THREAD_COMMENTS_PER_POST = 30;

export function featureTerms(f: { name: string; match_terms: unknown }): string[] {
  const extra = Array.isArray(f.match_terms) ? (f.match_terms as unknown[]).filter((t): t is string => typeof t === "string") : [];
  return [f.name, ...extra].map((t) => t.trim()).filter(Boolean);
}

/**
 * Link collected posts/comments to a company's tracked features (feature_mentions, pending analysis).
 * Idempotent: existing links are kept. Returns the number of new links.
 */
export async function syncFeatureMentions(companyId: number, featureId?: number): Promise<number> {
  const { rows: features } = await db().query(
    `SELECT id, workspace_id, company_id, name, match_terms, keyword_id FROM company_features
     WHERE company_id = $1 AND status = 'active' ${featureId ? "AND id = $2" : ""}`,
    featureId ? [companyId, featureId] : [companyId],
  );
  if (!features.length) return 0;
  const { rows: items } = await db().query(
    `SELECT analysis_id, content_type, company_post_id, title, body, score
     FROM v_company_feedback WHERE company_id = $1 AND content_status = 'available'`,
    [companyId],
  );
  const posts = items.filter((i) => i.content_type === "post");
  // Posts each feature's own Reddit search found (company_post_id sets per keyword).
  const { rows: found } = await db().query(
    `SELECT DISTINCT keyword_id, company_post_id FROM content_discoveries
     WHERE company_id = $1 AND content_type = 'post' AND keyword_id = ANY($2)`,
    [companyId, features.map((f) => f.keyword_id).filter(Boolean)],
  );
  const comments = items.filter((i) => i.content_type === "comment");
  let created = 0;

  for (const f of features) {
    const terms = featureTerms(f);
    const links: { analysisId: number; reason: "text" | "search" | "thread" }[] = [];
    const threadPosts = new Set<number>();
    const fromSearch = new Set(found.filter((r) => r.keyword_id === f.keyword_id).map((r) => r.company_post_id as number));
    for (const p of posts) {
      if (mentionsAny(`${p.title}\n${p.body ?? ""}`, terms)) {
        links.push({ analysisId: p.analysis_id, reason: "text" });
        if (mentionsAny(p.title, terms)) threadPosts.add(p.company_post_id); // the thread itself is about the feature
      } else if (fromSearch.has(p.company_post_id)) {
        // Found by the feature's own search ("Micro-Curved OLED panel") — let the AI judge it.
        links.push({ analysisId: p.analysis_id, reason: "search" });
        threadPosts.add(p.company_post_id);
      }
    }
    const perThread = new Map<number, number>();
    // Highest-scored thread comments first, so the cap keeps the most visible ones.
    for (const c of [...comments].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))) {
      if (mentionsAny(c.body ?? "", terms)) { links.push({ analysisId: c.analysis_id, reason: "text" }); continue; }
      if (threadPosts.has(c.company_post_id)) {
        const n = perThread.get(c.company_post_id) ?? 0;
        if (n < MAX_THREAD_COMMENTS_PER_POST) { links.push({ analysisId: c.analysis_id, reason: "thread" }); perThread.set(c.company_post_id, n + 1); }
      }
    }
    if (!links.length) continue;
    const r = await db().query(
      `INSERT INTO feature_mentions (workspace_id, company_id, feature_id, analysis_id, match_reason)
       SELECT $1, $2, $3, x.analysis_id, x.reason FROM unnest($4::bigint[], $5::text[]) AS x(analysis_id, reason)
       ON CONFLICT (feature_id, analysis_id) DO NOTHING`,
      [f.workspace_id, f.company_id, f.id, links.map((l) => l.analysisId), links.map((l) => l.reason)],
    );
    created += r.rowCount ?? 0;
  }
  return created;
}
