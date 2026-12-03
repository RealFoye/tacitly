/**
 * Periodic upkeep — tacitly's "sleep". Runs after every `learn` and on its own:
 *
 * - apply review dates (active → stale when it is time to re-verify);
 * - apply outcomes from people, agents and later sessions (renew what helps,
 *   flag or take back what keeps failing);
 * - validate knowledge that keeps recurring and keeps working, without clicks;
 * - retire one-off candidates that never came back;
 * - surface what needs a person: stale cards, likely duplicates, cards ready
 *   to share with a team.
 */
import type { KnowledgeBase } from "./kb.js";
import { tallyOf } from "./ledger.js";
import {
  applyOutcomes,
  autoValidate,
  expireCandidate,
  readyToPromote,
  refresh,
} from "./lifecycle.js";
import { MERGE_THRESHOLD_DUPLICATES, similarPairs } from "./similar.js";
import type { Card } from "./types.js";

export interface MaintainReport {
  changed: { id: string; from: string; to: string }[];
  /** observed → validated by machine evidence. */
  validated: string[];
  /** validated → observed because it kept failing. */
  demoted: string[];
  /** candidates retired because they were never seen again. */
  expired: string[];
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
    validated: [],
    demoted: [],
    expired: [],
    stale: [],
    promotable: [],
    duplicates: [],
    formatErrors: errors.map((e) => e.message),
  };
  const updated: Card[] = [];
  for (const card of cards) {
    const tally = tallyOf(usage.get(card.id));
    let next = refresh(card, kb.policy, now);
    next = applyOutcomes(next, tally, kb.policy, now);
    next = autoValidate(next, tally, kb.policy, now);
    next = expireCandidate(next, kb.policy, now);

    if (card.trust === "observed" && next.trust === "validated") report.validated.push(card.id);
    if (card.trust === "validated" && next.trust === "observed") report.demoted.push(card.id);
    if (card.status === "candidate" && next.status === "retired") report.expired.push(card.id);
    if (next.status !== card.status) {
      report.changed.push({ id: card.id, from: card.status, to: next.status });
    }
    if (
      next.status !== card.status ||
      next.trust !== card.trust ||
      next.reviewBy !== card.reviewBy
    ) {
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
