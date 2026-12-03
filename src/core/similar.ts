import { similarity } from "./text.js";
import type { Card } from "./types.js";

/** Lower than the merge threshold: we only *suggest* these to a person. */
export const MERGE_THRESHOLD_DUPLICATES = 0.45;

export function cardSimilarity(a: Card, b: Card): number {
  if (a.kind !== b.kind) return 0;
  return Math.max(
    similarity(a.title, b.title),
    similarity(`${a.title} ${a.summary}`, `${b.title} ${b.summary}`),
  );
}

export function similarPairs(
  cards: Card[],
  threshold: number,
): { a: Card; b: Card; score: number }[] {
  const pairs: { a: Card; b: Card; score: number }[] = [];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const score = cardSimilarity(cards[i]!, cards[j]!);
      if (score >= threshold) pairs.push({ a: cards[i]!, b: cards[j]!, score });
    }
  }
  return pairs.sort((x, y) => y.score - x.score);
}
