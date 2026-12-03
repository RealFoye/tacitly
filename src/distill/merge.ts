/**
 * Decide what a new candidate means for the knowledge base:
 *
 * - `merge`    it restates an existing card: add the observation (and the
 *              confirmation, if any) to that card; never rewrite its text.
 * - `suppress` it restates a card a person rejected: drop it.
 * - `create`   it is new: add it to the inbox.
 */
import { similarity } from "../core/text.js";
import type { Card } from "../core/types.js";
import type { Candidate } from "./candidate.js";

export const MERGE_THRESHOLD = 0.55;

export type MergeDecision =
  | { action: "create" }
  | { action: "merge"; target: Card; score: number }
  | { action: "suppress"; target: Card; score: number };

export function closest(
  candidate: Pick<Candidate, "kind" | "title" | "summary">,
  cards: Card[],
): { card: Card; score: number } | undefined {
  let best: { card: Card; score: number } | undefined;
  for (const card of cards) {
    if (card.kind !== candidate.kind) continue;
    const score = Math.max(
      similarity(candidate.title, card.title),
      similarity(`${candidate.title} ${candidate.summary}`, `${card.title} ${card.summary}`),
    );
    if (!best || score > best.score) best = { card, score };
  }
  return best;
}

export function decide(candidate: Candidate, cards: Card[]): MergeDecision {
  const best = closest(candidate, cards);
  if (!best || best.score < MERGE_THRESHOLD) return { action: "create" };
  if (best.card.trust === "rejected") {
    return { action: "suppress", target: best.card, score: best.score };
  }
  return { action: "merge", target: best.card, score: best.score };
}
