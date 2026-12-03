/**
 * Lifecycle rules. Every function here is pure: it takes a card and returns a
 * new one. The rules are the heart of the project, so they are small and
 * heavily tested.
 *
 * 1. Trust is bound to content. Change the words and the card drops back to
 *    `observed`, unless the change is made by a reviewer as part of a review.
 * 2. Confirmations count once per person per version. A confirmation for an
 *    older version never upgrades the current one.
 * 3. Candidates are never served. A card becomes active only when its trust
 *    reaches the knowledge base's `activateAt` level.
 * 4. Expiry means "re-verify", not "delete". Past `reviewBy` a card is served
 *    as stale; a successful use or a confirmation renews it.
 * 5. Agent-reported failures can mark a card stale. Only a person can reject.
 */
import { fingerprintOf } from "./card.js";
import {
  atLeast,
  type Card,
  type Confirmation,
  type Evidence,
  type Policy,
  type Status,
  type Trust,
} from "./types.js";

export const DEFAULT_PERSONAL_POLICY: Policy = {
  activateAt: "confirmed",
  reviewEveryDays: 120,
  minConfirmationsToPromote: 1,
  staleAfterWrong: 2,
  maxEvidence: 8,
};

export const DEFAULT_TEAM_POLICY: Policy = {
  activateAt: "reviewed",
  reviewEveryDays: 180,
  minConfirmationsToPromote: 2,
  staleAfterWrong: 2,
  maxEvidence: 12,
};

const DAY_MS = 86_400_000;

function addDays(now: Date, days: number): string {
  return new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Status the card should have given its trust, review date and policy. */
export function computeStatus(card: Card, policy: Policy, now: Date): Status {
  if (card.trust === "rejected") return "retired";
  if (card.status === "retired") return "retired";
  if (!atLeast(card.trust, policy.activateAt)) return "candidate";
  if (card.status === "stale") return "stale";
  if (card.reviewBy && now.toISOString().slice(0, 10) > card.reviewBy) return "stale";
  return "active";
}

function settle(card: Card, policy: Policy, now: Date): Card {
  const status = computeStatus(card, policy, now);
  const next = { ...card, status };
  if (status === "active" && !next.reviewBy && policy.reviewEveryDays > 0) {
    next.reviewBy = addDays(now, policy.reviewEveryDays);
  }
  return next;
}

export interface NewCardInput {
  id: string;
  kind: Card["kind"];
  title: string;
  summary: string;
  when?: string | undefined;
  body: string;
  scope: Card["scope"];
  project?: string | undefined;
  tags?: string[];
  links?: string[];
  trust?: Trust;
  evidence?: Evidence[];
  confirmations?: Confirmation[];
}

export function createCard(input: NewCardInput, policy: Policy, now: Date): Card {
  const iso = now.toISOString();
  const card: Card = {
    id: input.id,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    when: input.when,
    status: "candidate",
    trust: input.trust ?? "observed",
    scope: input.scope,
    project: input.project,
    version: 1,
    fingerprint: "",
    created: iso,
    updated: iso,
    observations: 1,
    confirmations: input.confirmations ?? [],
    evidence: (input.evidence ?? []).slice(-policy.maxEvidence),
    tags: dedupe(input.tags ?? []),
    links: dedupe(input.links ?? []),
    body: input.body.trim(),
  };
  card.fingerprint = fingerprintOf(card);
  return settle(card, policy, now);
}

export interface ContentPatch {
  title?: string;
  summary?: string;
  when?: string | undefined;
  body?: string;
}

/**
 * Apply a wording change. If the fingerprint changes, the version increments
 * and trust resets to `observed` — unless `reviewedBy` is given, in which case
 * the editor is vouching for the new text and it becomes `reviewed`.
 */
export function changeContent(
  card: Card,
  patch: ContentPatch,
  policy: Policy,
  now: Date,
  options: { reviewedBy?: string } = {},
): Card {
  const next: Card = {
    ...card,
    title: patch.title ?? card.title,
    summary: patch.summary ?? card.summary,
    when: "when" in patch ? patch.when : card.when,
    body: (patch.body ?? card.body).trim(),
  };
  const fingerprint = fingerprintOf(next);
  if (fingerprint === card.fingerprint) return card;
  next.fingerprint = fingerprint;
  next.version = card.version + 1;
  next.updated = now.toISOString();
  if (options.reviewedBy) {
    next.trust = "reviewed";
    next.confirmations = [
      ...card.confirmations,
      { by: options.reviewedBy, at: now.toISOString(), version: next.version, via: "review" },
    ];
    next.status = "active";
    next.reviewBy = policy.reviewEveryDays > 0 ? addDays(now, policy.reviewEveryDays) : undefined;
  } else {
    next.trust = card.trust === "rejected" ? "rejected" : "observed";
    if (next.status !== "retired") next.status = "candidate";
  }
  return settle(next, policy, now);
}

/** Distinct people who confirmed the current version. */
export function currentConfirmers(card: Card): string[] {
  return dedupe(card.confirmations.filter((c) => c.version === card.version).map((c) => c.by));
}

/**
 * Record that a person vouched for the card. Ignored when it refers to an
 * older version (late feedback must not bless new wording).
 */
export function confirm(
  card: Card,
  confirmation: Omit<Confirmation, "version"> & { version?: number },
  policy: Policy,
  now: Date,
): Card {
  const version = confirmation.version ?? card.version;
  if (version !== card.version) return card;
  if (card.trust === "rejected") return card;
  const already = card.confirmations.some((c) => c.by === confirmation.by && c.version === version);
  const confirmations = already
    ? card.confirmations
    : [...card.confirmations, { ...confirmation, version }];
  const trust: Trust = atLeast(card.trust, "confirmed") ? card.trust : "confirmed";
  const next: Card = {
    ...card,
    trust,
    confirmations,
    updated: already ? card.updated : now.toISOString(),
    status: card.status === "stale" ? "active" : card.status,
  };
  return renew(settle(next, policy, now), policy, now);
}

export type ReviewDecision = "accept" | "reject";

/** A reviewer read the card text and decided. */
export function review(
  card: Card,
  decision: ReviewDecision,
  by: string,
  policy: Policy,
  now: Date,
): Card {
  const iso = now.toISOString();
  if (decision === "reject") {
    return { ...card, trust: "rejected", status: "retired", updated: iso };
  }
  const next: Card = {
    ...card,
    trust: "reviewed",
    status: "active",
    updated: iso,
    confirmations: card.confirmations.some((c) => c.by === by && c.version === card.version)
      ? card.confirmations
      : [...card.confirmations, { by, at: iso, version: card.version, via: "review" }],
  };
  return renew(settle(next, policy, now), policy, now);
}

/** Another session produced the same knowledge. Wording is not changed. */
export function observeAgain(card: Card, evidence: Evidence, policy: Policy, now: Date): Card {
  const seen = card.evidence.some(
    (e) => e.session === evidence.session && e.source === evidence.source,
  );
  if (seen) return card;
  return {
    ...card,
    observations: card.observations + 1,
    evidence: [...card.evidence, evidence].slice(-policy.maxEvidence),
    updated: now.toISOString(),
  };
}

/** Push the review date out after a successful use or a confirmation. */
export function renew(card: Card, policy: Policy, now: Date): Card {
  if (policy.reviewEveryDays <= 0) return card;
  if (card.status !== "active" && card.status !== "stale") return card;
  const reviewBy = addDays(now, policy.reviewEveryDays);
  if (card.reviewBy && card.reviewBy >= reviewBy) return card;
  return { ...card, reviewBy, status: "active" };
}

export interface OutcomeTally {
  helped: number;
  wrong: number;
  notApplicable: number;
}

/**
 * Apply agent-reported outcomes for the current version. Successes renew the
 * card; repeated failures that outnumber successes mark it stale so a person
 * looks at it. Agents can never reject a card on their own.
 */
export function applyOutcomes(card: Card, tally: OutcomeTally, policy: Policy, now: Date): Card {
  if (card.status !== "active" && card.status !== "stale") return card;
  if (tally.wrong >= policy.staleAfterWrong && tally.wrong > tally.helped) {
    return card.status === "stale" ? card : { ...card, status: "stale" };
  }
  if (tally.helped > 0) return renew(card, policy, now);
  return card;
}

/** Re-evaluate status (e.g. review dates passing). */
export function refresh(card: Card, policy: Policy, now: Date): Card {
  const status = computeStatus(card, policy, now);
  return status === card.status ? card : { ...card, status };
}

/** Whether a card in a personal knowledge base is ready to be proposed to a team. */
export function readyToPromote(card: Card, policy: Policy): boolean {
  if (card.status !== "active") return false;
  if (!atLeast(card.trust, "confirmed")) return false;
  return currentConfirmers(card).length >= policy.minConfirmationsToPromote;
}

export function dedupe<T>(items: T[]): T[] {
  return [...new Set(items)];
}
