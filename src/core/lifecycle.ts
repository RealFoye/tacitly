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
 * 6. The machine can vouch, a little. Knowledge that keeps recurring in
 *    independent sessions and keeps working becomes `validated` without any
 *    click; if it then keeps failing, the machine takes that back. Only
 *    `observed` and `validated` are ever changed automatically.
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

export const DEFAULT_AUTO_VALIDATE = {
  enabled: true,
  minSessions: 3,
  minDays: 2,
  minSuccesses: 2,
  minSuccessfulUses: 2,
};

/** Personal: machine-validated knowledge is used automatically. */
export const DEFAULT_PERSONAL_POLICY: Policy = {
  activateAt: "validated",
  reviewEveryDays: 120,
  minConfirmationsToPromote: 1,
  staleAfterWrong: 2,
  maxEvidence: 8,
  autoValidate: { ...DEFAULT_AUTO_VALIDATE },
  candidateTtlDays: 60,
};

/** Team: machine validation ranks the review queue, but a reviewer still decides. */
export const DEFAULT_TEAM_POLICY: Policy = {
  activateAt: "reviewed",
  reviewEveryDays: 180,
  minConfirmationsToPromote: 2,
  staleAfterWrong: 2,
  maxEvidence: 12,
  autoValidate: { ...DEFAULT_AUTO_VALIDATE },
  candidateTtlDays: 90,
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
  next.versionAt = now.toISOString();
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
    // Knowledge that expired from the inbox comes back when it recurs.
    status: card.status === "retired" && card.trust !== "rejected" ? "candidate" : card.status,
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
  /** Later sessions that used the card and then went well (approval or silent success). */
  succeededAfterUse?: number;
  /** Later sessions that used the card and then went badly (correction or failure). */
  failedAfterUse?: number;
}

/**
 * Apply agent-reported outcomes for the current version. Successes renew the
 * card; repeated failures that outnumber successes mark it stale so a person
 * looks at it. Agents can never reject a card on their own.
 */
export function applyOutcomes(card: Card, tally: OutcomeTally, policy: Policy, now: Date): Card {
  if (card.status !== "active" && card.status !== "stale") return card;
  const good = tally.helped + (tally.succeededAfterUse ?? 0);
  const bad = tally.wrong + (tally.failedAfterUse ?? 0);
  if (bad >= policy.staleAfterWrong && bad > good) {
    // The machine vouched for it, the machine takes it back.
    if (card.trust === "validated") {
      return settle({ ...card, trust: "observed", status: "candidate" }, policy, now);
    }
    return card.status === "stale" ? card : { ...card, status: "stale" };
  }
  if (good > 0) return renew(card, policy, now);
  return card;
}

export interface MachineEvidence {
  sessions: number;
  days: number;
  successes: number;
  failures: number;
  successfulUses: number;
  failedUses: number;
}

/** What the machine knows about a card, counting only evidence for its current wording. */
export function machineEvidence(card: Card, tally?: OutcomeTally): MachineEvidence {
  const evidence = card.evidence.filter((e) => !card.versionAt || e.at >= card.versionAt);
  const sessions = new Map<string, string | undefined>();
  const days = new Set<string>();
  for (const e of evidence) {
    if (e.signal === "agent_proposal" || e.signal === "manual") continue;
    const key = `${e.source}:${e.session}`;
    if (!sessions.has(key) || e.outcome === "success" || e.outcome === "failure") {
      sessions.set(key, e.outcome);
    }
    days.add(e.at.slice(0, 10));
  }
  const outcomes = [...sessions.values()];
  return {
    // Evidence is capped, so the observation count is the better session total
    // as long as the wording has not changed.
    sessions: card.versionAt ? sessions.size : Math.max(sessions.size, card.observations),
    days: days.size,
    successes: outcomes.filter((o) => o === "success").length,
    failures: outcomes.filter((o) => o === "failure").length,
    successfulUses: (tally?.helped ?? 0) + (tally?.succeededAfterUse ?? 0),
    failedUses: (tally?.wrong ?? 0) + (tally?.failedAfterUse ?? 0),
  };
}

/**
 * Learning without clicks. An `observed` card becomes `validated` when either
 *
 * - it recurred: seen in enough independent sessions, on enough different
 *   days, and those paths mostly ended well; or
 * - it proved itself: agents looked it up in later sessions and the work
 *   went well each time.
 *
 * It never applies when failures outweigh successes.
 */
export function autoValidate(
  card: Card,
  tally: OutcomeTally | undefined,
  policy: Policy,
  now: Date,
): Card {
  const rules = policy.autoValidate;
  if (!rules.enabled || card.trust !== "observed" || card.status === "retired") return card;
  const ev = machineEvidence(card, tally);
  if (ev.failedUses > ev.successfulUses) return card;
  if (ev.failures > 0 && ev.failures >= ev.successes) return card;
  const recurred =
    ev.sessions >= rules.minSessions &&
    ev.days >= rules.minDays &&
    ev.successes >= rules.minSuccesses;
  const proven = ev.successfulUses >= rules.minSuccessfulUses && ev.failedUses === 0;
  if (!recurred && !proven) return card;
  const next = settle({ ...card, trust: "validated", updated: now.toISOString() }, policy, now);
  return renew(next, policy, now);
}

/**
 * Keep the inbox from silting up: a candidate that was seen once and never
 * again within `candidateTtlDays` is retired (not rejected, so it comes back
 * if it recurs later).
 */
export function expireCandidate(card: Card, policy: Policy, now: Date): Card {
  if (policy.candidateTtlDays <= 0) return card;
  if (card.status !== "candidate" || card.trust !== "observed") return card;
  if (card.observations >= policy.autoValidate.minSessions) return card;
  const lastSeenMs = Math.max(
    Date.parse(card.updated),
    ...card.evidence.map((e) => Date.parse(e.at)).filter(Number.isFinite),
  );
  const ageDays = (now.getTime() - lastSeenMs) / DAY_MS;
  if (!(ageDays > policy.candidateTtlDays)) return card;
  return { ...card, status: "retired" };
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
