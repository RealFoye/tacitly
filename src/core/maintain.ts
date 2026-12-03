/**
 * Periodic upkeep ("sleep"): apply review dates and reported outcomes, and
 * surface what needs a person's attention: stale cards, likely duplicates,
 * and cards ready to be promoted to a team.
 */
import type { KnowledgeBase } from "./kb.js";
import { applyOutcomes, readyToPromote, refresh } from "./lifecycle.js";
import { MERGE_THRESHOLD_DUPLICATES, similarPairs } from "./similar.js";
import type { Card } from "./types.js";

export interface MaintainReport {
  changed: { id: string; from: string; to: string }[];
  stale: string[];
  promotable: string[];
  duplicates: { a: string; b: string; score: number }[];
  formatErrors: string[];
}

export async function maintain(
  kb: KnowledgeBase,
  options: { now?: Date; dryRun?: boolean } = {},
): Promise<MaintainReport> {
  const now = options.now ?? new Date();
  const { cards, errors } = await kb.load();
  const versions = new Map(cards.map((c) => [c.id, c.version]));
  const usage = await kb.ledger.usage(versions);
  const report: MaintainReport = {
    changed: [],
    stale: [],
    promotable: [],
    duplicates: [],
    formatErrors: errors.map((e) => e.message),
  };
  const updated: Card[] = [];
  for (const card of cards) {
    let next = refresh(card, kb.policy, now);
    const u = usage.get(card.id);
    if (u) {
      next = applyOutcomes(
        next,
        { helped: u.helped, wrong: u.wrong, notApplicable: u.notApplicable },
        kb.policy,
        now,
      );
    }
    if (next.status !== card.status || next.reviewBy !== card.reviewBy) {
      if (next.status !== card.status) {
        report.changed.push({ id: card.id, from: card.status, to: next.status });
      }
      if (!options.dryRun) await kb.save(next);
    }
    updated.push(next);
  }
  for (const card of updated) {
    if (card.status === "stale") report.stale.push(card.id);
    if (kb.scope === "personal" && readyToPromote(card, kb.policy)) report.promotable.push(card.id);
  }
  const live = updated.filter((c) => c.status !== "retired" && c.trust !== "rejected");
  report.duplicates = similarPairs(live, MERGE_THRESHOLD_DUPLICATES).map((p) => ({
    a: p.a.id,
    b: p.b.id,
    score: Math.round(p.score * 100) / 100,
  }));
  return report;
}
