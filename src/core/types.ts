/**
 * Core vocabulary.
 *
 * A *card* is one unit of knowledge (a procedure, a pitfall, a preference...).
 * Cards are plain Markdown files with YAML frontmatter so they can be diffed,
 * reviewed in a pull request and loaded by any tool.
 */

export const KINDS = [
  "procedure",
  "pitfall",
  "preference",
  "term",
  "clarification",
  "example",
] as const;
export type Kind = (typeof KINDS)[number];

export const KIND_DESCRIPTIONS: Record<Kind, string> = {
  procedure: "How to get a recurring task done: the minimal steps that worked.",
  pitfall: "Something that failed, why it failed, and what to do instead.",
  preference: "An explicit rule or preference stated by a person.",
  term: "Vocabulary: what a word, abbreviation or nickname means here.",
  clarification: "An ambiguity that should be resolved by asking a question first.",
  example: "A verified input and the output that was accepted for it.",
};

/**
 * Trust levels, weakest to strongest. Order matters.
 *
 * - `rejected`  a person said it is wrong; never served.
 * - `observed`  extracted from real work; nobody vouched for it yet.
 * - `validated` no person vouched for it, but the machine has evidence: it
 *               kept recurring in independent sessions and those paths
 *               worked, or agents used it repeatedly and the work succeeded.
 * - `confirmed` a person signalled that it worked (approval in the session,
 *               a thumbs-up, or `tacitly confirm`).
 * - `reviewed`  a reviewer read the card text itself and accepted it.
 */
export const TRUST_LEVELS = ["rejected", "observed", "validated", "confirmed", "reviewed"] as const;
export type Trust = (typeof TRUST_LEVELS)[number];

/**
 * Lifecycle status.
 *
 * - `candidate` waiting in the inbox; never served to agents.
 * - `active`    served to agents.
 * - `stale`     served, but flagged: past its review date or reported wrong.
 * - `retired`   kept for history; never served.
 */
export const STATUSES = ["candidate", "active", "stale", "retired"] as const;
export type Status = (typeof STATUSES)[number];

export const SCOPES = ["personal", "team", "org"] as const;
export type Scope = (typeof SCOPES)[number];

export const SIGNAL_KINDS = [
  "success",
  "confirmation",
  "correction",
  "explicit_memory",
  "failure_recovery",
  "feedback_up",
  "feedback_down",
  "knowledge_retrieved",
  "agent_proposal",
  "manual",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** How the work went after the knowledge was applied, judged without a person. */
export const PATH_OUTCOMES = ["success", "failure", "unknown"] as const;
export type PathOutcome = (typeof PATH_OUTCOMES)[number];

/** Where a card came from. Quotes are redacted and short. */
export interface Evidence {
  source: string;
  session: string;
  at: string;
  signal: SignalKind;
  quote?: string | undefined;
  /** Did the path this evidence belongs to end well? */
  outcome?: PathOutcome | undefined;
}

/** A person vouching for a specific version of a card. */
export interface Confirmation {
  by: string;
  at: string;
  version: number;
  via: "session" | "feedback" | "review" | "cli" | "promotion";
}

export interface Card {
  id: string;
  kind: Kind;
  title: string;
  /** One sentence. Used for search, skill descriptions and AGENTS.md bullets. */
  summary: string;
  /** When the knowledge applies (trigger). Optional. */
  when?: string | undefined;
  status: Status;
  trust: Trust;
  scope: Scope;
  /** Project the knowledge was learned in (directory basename). Absent = general. */
  project?: string | undefined;
  version: number;
  /** Hash of the content. Trust is bound to it: change the content, lose the trust. */
  fingerprint: string;
  /** When the current wording started (set on edits). Older machine evidence does not count for it. */
  versionAt?: string | undefined;
  created: string;
  updated: string;
  /** After this date the card is served as stale until someone re-verifies it. */
  reviewBy?: string | undefined;
  /** How many independent sessions produced this knowledge. */
  observations: number;
  confirmations: Confirmation[];
  evidence: Evidence[];
  tags: string[];
  links: string[];
  body: string;
}

export interface AutoValidatePolicy {
  enabled: boolean;
  /** Independent sessions in which the knowledge appeared. */
  minSessions: number;
  /** Distinct days across those sessions (one long day of retries is not recurrence). */
  minDays: number;
  /** Sessions in which the path ended well (tools succeeded, nobody corrected it). */
  minSuccesses: number;
  /** Alternatively: later sessions that looked it up and then succeeded, with no failures. */
  minSuccessfulUses: number;
}

export interface Policy {
  /** Minimum trust before a card leaves the inbox and is served. */
  activateAt: Trust;
  /** Days until an active card must be re-verified. 0 disables. */
  reviewEveryDays: number;
  /** Distinct people who must confirm before a promotion is suggested. */
  minConfirmationsToPromote: number;
  /** Failures after use (outnumbering successes) that mark a card stale. */
  staleAfterWrong: number;
  /** Evidence entries kept per card. */
  maxEvidence: number;
  /** Learning without clicks: when the machine may mark knowledge `validated`. */
  autoValidate: AutoValidatePolicy;
  /** Candidates not seen again within this many days are retired. 0 disables. */
  candidateTtlDays: number;
}

export function trustRank(trust: Trust): number {
  return TRUST_LEVELS.indexOf(trust);
}

export function atLeast(trust: Trust, minimum: Trust): boolean {
  return trustRank(trust) >= trustRank(minimum);
}

export function isKind(value: unknown): value is Kind {
  return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

export function isTrust(value: unknown): value is Trust {
  return typeof value === "string" && (TRUST_LEVELS as readonly string[]).includes(value);
}
