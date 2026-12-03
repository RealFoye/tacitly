/**
 * Promotion moves knowledge from a personal knowledge base into a shared one.
 *
 * - Only cards a person already vouched for can be promoted.
 * - Text is redacted again with stricter rules (emails, phones, IP addresses,
 *   home paths are always removed).
 * - Personal evidence (session ids, quotes) does not leave the personal base;
 *   the team copy records only that a person promoted it.
 * - If the team already has the same knowledge, promotion adds an independent
 *   confirmation instead of a duplicate. That is how "N people found this
 *   useful" accumulates before a reviewer accepts it.
 */

import { closest, MERGE_THRESHOLD } from "../distill/merge.js";
import type { KnowledgeBase } from "./kb.js";
import { confirm, createCard, currentConfirmers, observeAgain } from "./lifecycle.js";
import { clip, shortHash } from "./text.js";
import { atLeast, type Card } from "./types.js";

export type PromoteResult =
  | { action: "created"; id: string; confirmations: number }
  | { action: "confirmed"; id: string; confirmations: number }
  | { action: "blocked"; reason: string };

export async function promote(
  card: Card,
  from: KnowledgeBase,
  to: KnowledgeBase,
  options: { by?: string; force?: boolean; now?: Date } = {},
): Promise<PromoteResult> {
  const now = options.now ?? new Date();
  const by = options.by ?? from.user;
  if (from.dir === to.dir) return { action: "blocked", reason: "source and target are the same" };
  if (!options.force) {
    if (card.status !== "active") {
      return {
        action: "blocked",
        reason: `card is ${card.status}; only active cards can be promoted`,
      };
    }
    if (!atLeast(card.trust, "confirmed")) {
      return { action: "blocked", reason: `card is only ${card.trust}; confirm it first` };
    }
  }
  const strict = (s: string) => to.strictRedactor(from.strictRedactor(s).text).text;
  const text = {
    title: clip(strict(card.title), 120),
    summary: clip(strict(card.summary), 300),
    when: card.when ? clip(strict(card.when), 200) : undefined,
    body: strict(card.body),
    tags: card.tags.map(strict),
  };
  const evidence = {
    source: "promotion",
    // An opaque reference: stable per person and card, reveals nothing else.
    session: shortHash(`${from.name}:${card.id}:${by}`, 12),
    at: now.toISOString(),
    signal: "manual" as const,
  };

  const teamCards = await to.cards();
  const match = closest({ kind: card.kind, title: text.title, summary: text.summary }, teamCards);
  if (match && match.score >= MERGE_THRESHOLD) {
    if (match.card.trust === "rejected") {
      return {
        action: "blocked",
        reason: `the team rejected similar knowledge (${match.card.id})`,
      };
    }
    let next = observeAgain(match.card, evidence, to.policy, now);
    next = confirm(next, { by, at: now.toISOString(), via: "promotion" }, to.policy, now);
    await to.save(next);
    await from.ledger.append({
      t: "review",
      at: now.toISOString(),
      id: card.id,
      action: "promote",
      by,
    });
    return { action: "confirmed", id: next.id, confirmations: currentConfirmers(next).length };
  }

  let created = createCard(
    {
      id: await to.newId(card.kind, text.title, text.tags),
      kind: card.kind,
      title: text.title,
      summary: text.summary,
      when: text.when,
      body: text.body,
      scope: to.scope,
      project: card.project,
      tags: text.tags,
      links: [],
      evidence: [evidence],
    },
    to.policy,
    now,
  );
  created = { ...created, observations: Math.max(1, card.observations) };
  created = confirm(created, { by, at: now.toISOString(), via: "promotion" }, to.policy, now);
  await to.save(created);
  await from.ledger.append({
    t: "review",
    at: now.toISOString(),
    id: card.id,
    action: "promote",
    by,
  });
  return { action: "created", id: created.id, confirmations: currentConfirmers(created).length };
}
