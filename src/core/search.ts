/**
 * Retrieval: BM25 over weighted fields, then a small, explainable re-rank by
 * trust, freshness, outcomes and project match. No embeddings are required, so
 * it works offline and gives the same answer every time. CJK text is handled
 * with character bigrams.
 */
import type { CardUsage } from "./ledger.js";
import { tokenize } from "./text.js";
import { type Card, type Kind, TRUST_LEVELS, trustRank } from "./types.js";

const FIELD_WEIGHTS = { title: 3, summary: 2, tags: 2, when: 1.5, body: 1 } as const;
const K1 = 1.2;
const B = 0.75;

interface IndexedDoc {
  card: Card;
  tf: Map<string, number>;
  length: number;
}

export interface SearchOptions {
  limit?: number;
  kinds?: Kind[];
  /** Current project (directory basename); matching cards get a small boost. */
  project?: string | undefined;
  /** Include candidates (for review tooling). Agents never see them. */
  includeCandidates?: boolean;
  usage?: Map<string, CardUsage>;
  now?: Date;
}

export interface ScoredCard {
  card: Card;
  score: number;
  relevance: number;
  /** True when the card should be double-checked before relying on it. */
  needsVerification: boolean;
}

function weightedTerms(card: Card): Map<string, number> {
  const tf = new Map<string, number>();
  const add = (text: string | undefined, weight: number) => {
    if (!text) return;
    for (const token of tokenize(text)) tf.set(token, (tf.get(token) ?? 0) + weight);
  };
  add(card.title, FIELD_WEIGHTS.title);
  add(card.summary, FIELD_WEIGHTS.summary);
  add(card.tags.join(" "), FIELD_WEIGHTS.tags);
  add(card.when, FIELD_WEIGHTS.when);
  add(card.body, FIELD_WEIGHTS.body);
  return tf;
}

export function servable(card: Card, includeCandidates = false): boolean {
  if (card.status === "active" || card.status === "stale") return true;
  return includeCandidates && card.status === "candidate";
}

export function search(cards: Card[], query: string, options: SearchOptions = {}): ScoredCard[] {
  const limit = options.limit ?? 5;
  const now = options.now ?? new Date();
  const pool = cards.filter(
    (c) =>
      servable(c, options.includeCandidates) &&
      (!options.kinds?.length || options.kinds.includes(c.kind)),
  );
  const queryTerms = [...new Set(tokenize(query))];
  if (pool.length === 0 || queryTerms.length === 0) return [];

  const docs: IndexedDoc[] = pool.map((card) => {
    const tf = weightedTerms(card);
    let length = 0;
    for (const v of tf.values()) length += v;
    return { card, tf, length };
  });
  const avgLength = docs.reduce((s, d) => s + d.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const term of queryTerms) {
    df.set(term, docs.filter((d) => d.tf.has(term)).length);
  }

  const raw = docs.map((doc) => {
    let score = 0;
    let matched = 0;
    for (const term of queryTerms) {
      const f = doc.tf.get(term);
      if (!f) continue;
      matched++;
      const n = df.get(term) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * doc.length) / avgLength)));
    }
    return { doc, score, coverage: matched / queryTerms.length };
  });

  const max = Math.max(...raw.map((r) => r.score));
  if (max <= 0) return [];

  const results: ScoredCard[] = [];
  for (const { doc, score, coverage } of raw) {
    if (score <= 0) continue;
    const card = doc.card;
    // Relevance blends BM25 (relative to the best hit) with query coverage so a
    // single rare word cannot outrank a card that matches the whole question.
    const relevance = 0.7 * (score / max) + 0.3 * coverage;
    const trust = trustRank(card.trust) / (TRUST_LEVELS.length - 1); // reviewed = 1
    const ageDays = Math.max(0, (now.getTime() - Date.parse(card.updated)) / 86_400_000);
    const freshness = Number.isFinite(ageDays) ? 0.5 ** (ageDays / 180) : 0.5;
    const u = options.usage?.get(card.id);
    const outcome = u ? (u.helped + 1) / (u.helped + u.wrong + 2) : 0.5;
    const projectBoost =
      options.project && card.project ? (card.project === options.project ? 0.05 : -0.05) : 0;
    const stalePenalty = card.status === "stale" ? 0.1 : 0;
    const final =
      0.6 * relevance + 0.2 * trust + 0.1 * freshness + 0.1 * outcome + projectBoost - stalePenalty;
    results.push({
      card,
      score: Math.round(final * 1000) / 1000,
      relevance: Math.round(relevance * 1000) / 1000,
      // Only a person's word lifts the "check before relying on it" flag.
      needsVerification:
        card.status === "stale" ||
        card.status === "candidate" ||
        card.trust === "observed" ||
        card.trust === "validated",
    });
  }
  results.sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id));
  return results.slice(0, limit);
}
