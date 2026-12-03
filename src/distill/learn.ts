/**
 * The learning pipeline: sessions in, candidate cards out.
 *
 *   list sessions → skip processed/running → detect signals
 *     → rules (explicit memories) + model (procedures, pitfalls, ...)
 *     → verify evidence → redact → merge / create / suppress
 *     → record what happened in the ledger
 */

import type { KnowledgeBase } from "../core/kb.js";
import { confirm, createCard, observeAgain } from "../core/lifecycle.js";
import { type MaintainReport, maintain } from "../core/maintain.js";
import { shortHash } from "../core/text.js";
import type { Card } from "../core/types.js";
import type { Episode, EpisodeRef, SourceAdapter } from "../ingest/episode.js";
import { renderEpisode } from "../ingest/render.js";
import { detectSignals, followUps, type Signal } from "../signals/detect.js";
import { type Candidate, type Dropped, redactCandidate, verifyExtraction } from "./candidate.js";
import { decide, type MergeDecision } from "./merge.js";
import { buildUserPrompt, type KnownCard, SYSTEM_PROMPT } from "./prompt.js";
import { type ExtractionProvider, ProviderError } from "./providers/types.js";
import { extractByRules } from "./rules.js";

export interface LearnOptions {
  sources: SourceAdapter[];
  provider: ExtractionProvider | null;
  since?: Date | undefined;
  project?: string | undefined;
  /** Maximum sessions to process in this run. */
  limit?: number;
  dryRun?: boolean;
  /** Process sessions that were modified recently (may still be running). */
  includeActive?: boolean;
  /** Ignore the processed-sessions cursor. */
  reprocess?: boolean;
  now?: Date;
  onSession?: (info: { episode: Episode; created: number; merged: number }) => void;
  /**
   * Gate the run like a background job ("sleep"): do nothing unless at least
   * `minHours` passed since the last run and `minSessions` new sessions are
   * waiting. Safe to call from a hook after every session.
   */
  auto?: { minHours: number; minSessions: number };
  /** Run `maintain` afterwards (auto-validation, expiry, outcomes). Default true. */
  maintain?: boolean;
}

export interface LearnReport {
  sessionsSeen: number;
  sessionsProcessed: number;
  skippedUnchanged: number;
  skippedActive: number;
  skippedTrivial: number;
  pending: number;
  signals: Record<string, number>;
  created: string[];
  merged: string[];
  confirmed: string[];
  suppressed: number;
  dropped: Dropped[];
  redactions: number;
  errors: { session: string; message: string }[];
  /** Set when the run did nothing on purpose (auto gate, or another run in progress). */
  skippedRun?: string;
  /** What upkeep did after learning: validated, demoted, expired... */
  maintenance?: MaintainReport;
}

function emptyReport(): LearnReport {
  return {
    sessionsSeen: 0,
    sessionsProcessed: 0,
    skippedUnchanged: 0,
    skippedActive: 0,
    skippedTrivial: 0,
    pending: 0,
    signals: {},
    created: [],
    merged: [],
    confirmed: [],
    suppressed: 0,
    dropped: [],
    redactions: 0,
    errors: [],
  };
}

function episodeHash(episode: Episode): string {
  return shortHash(JSON.stringify(episode.turns), 16);
}

/** Sessions too small to teach anything. */
function isTrivial(episode: Episode): boolean {
  const userTurns = episode.turns.filter((t) => t.role === "user").length;
  const toolCalls = episode.turns.reduce((n, t) => n + t.tools.length, 0);
  return userTurns === 0 || (episode.turns.length < 3 && toolCalls === 0);
}

export async function learn(kb: KnowledgeBase, options: LearnOptions): Promise<LearnReport> {
  const now = options.now ?? new Date();
  if (options.dryRun) return run(kb, options, now);
  const release = await kb.lock(now);
  if (!release) {
    return { ...emptyReport(), skippedRun: "another learn run is in progress" };
  }
  try {
    return await run(kb, options, now);
  } finally {
    await release();
  }
}

async function run(kb: KnowledgeBase, options: LearnOptions, now: Date): Promise<LearnReport> {
  const report = emptyReport();
  const state = await kb.readState();
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const idleMs = kb.config.idleMinutes * 60_000;
  let cards = await kb.cards();
  const writes = new Map<string, Card>();

  const remember = (card: Card) => {
    writes.set(card.id, card);
    cards = [...cards.filter((c) => c.id !== card.id), card];
  };

  const refs: EpisodeRef[] = [];
  for (const source of options.sources) {
    for await (const ref of source.list({ since: options.since, project: options.project })) {
      refs.push(ref);
    }
  }
  refs.sort((a, b) => a.modifiedAt.getTime() - b.modifiedAt.getTime());

  if (options.auto) {
    const hoursSince = state.lastRunAt
      ? (now.getTime() - Date.parse(state.lastRunAt)) / 3_600_000
      : Number.POSITIVE_INFINITY;
    if (hoursSince < options.auto.minHours) {
      report.skippedRun = `last run ${hoursSince.toFixed(1)}h ago (waits ${options.auto.minHours}h)`;
      return report;
    }
    const waiting = refs.filter(
      (ref) =>
        state.processed[`file:${ref.source}:${ref.path}`] !== ref.fingerprint &&
        (options.includeActive || now.getTime() - ref.modifiedAt.getTime() >= idleMs),
    ).length;
    if (waiting < options.auto.minSessions) {
      report.skippedRun = `${waiting} new session(s) waiting (waits for ${options.auto.minSessions})`;
      return report;
    }
  }
  const adapters = new Map(options.sources.map((s) => [s.name, s]));
  let aborted = false;

  for (const ref of refs) {
    const fileKey = `file:${ref.source}:${ref.path}`;
    if (!options.reprocess && state.processed[fileKey] === ref.fingerprint) {
      report.skippedUnchanged++;
      continue;
    }
    if (!options.includeActive && now.getTime() - ref.modifiedAt.getTime() < idleMs) {
      report.skippedActive++;
      continue;
    }
    if (report.sessionsProcessed >= limit) {
      report.pending++;
      continue;
    }
    let episodes: Episode[];
    try {
      episodes = await adapters.get(ref.source)!.load(ref);
    } catch (err) {
      report.errors.push({ session: ref.id, message: (err as Error).message });
      continue;
    }
    let fileDone = true;
    for (const episode of episodes) {
      report.sessionsSeen++;
      if (options.project && episode.project && !projectMatches(episode.project, options.project)) {
        continue;
      }
      const episodeKey = `ep:${episode.source}:${episode.id}`;
      const hash = episodeHash(episode);
      if (!options.reprocess && state.processed[episodeKey] === hash) {
        report.skippedUnchanged++;
        continue;
      }
      if (isTrivial(episode)) {
        report.skippedTrivial++;
        state.processed[episodeKey] = hash;
        continue;
      }
      if (report.sessionsProcessed >= limit) {
        report.pending++;
        fileDone = false;
        continue;
      }
      try {
        const outcome = await processEpisode(kb, episode, cards, options, now, report);
        for (const card of outcome.cards) remember(card);
        state.processed[episodeKey] = hash;
        report.sessionsProcessed++;
        options.onSession?.({ episode, created: outcome.created, merged: outcome.merged });
      } catch (err) {
        const message = (err as Error).message;
        if (err instanceof ProviderError && err.fatal) {
          report.errors.push({ session: "(run stopped)", message });
          fileDone = false;
          aborted = true;
          break;
        }
        report.errors.push({ session: `${episode.source}:${episode.id}`, message });
        // Retry later only when the failure is temporary.
        if (err instanceof ProviderError && !err.retryable) state.processed[episodeKey] = hash;
        else fileDone = false;
      }
    }
    if (fileDone) state.processed[fileKey] = ref.fingerprint;
    if (aborted) break;
  }

  if (!options.dryRun) {
    for (const card of writes.values()) await kb.save(card);
    state.lastRunAt = now.toISOString();
    await kb.writeState(state);
    if (options.maintain ?? true) report.maintenance = await maintain(kb, { now });
  }
  return report;
}

function projectMatches(episodeProject: string, filter: string): boolean {
  const base = filter.split(/[\\/]/).filter(Boolean).pop() ?? filter;
  return episodeProject === filter || episodeProject === base;
}

async function processEpisode(
  kb: KnowledgeBase,
  episode: Episode,
  cards: Card[],
  options: LearnOptions,
  now: Date,
  report: LearnReport,
): Promise<{ cards: Card[]; created: number; merged: number }> {
  const actor = kb.user;
  const signals = detectSignals(episode);
  for (const s of signals) report.signals[s.kind] = (report.signals[s.kind] ?? 0) + 1;

  const candidates: Candidate[] = extractByRules(episode, signals, actor);

  if (options.provider) {
    const rendered = renderEpisode(episode, {
      maxChars: kb.config.distill.maxTranscriptChars,
      keep: new Set(signals.map((s) => s.turn)),
      redactor: kb.redactor,
    });
    report.redactions += Object.values(rendered.findings).reduce((a, b) => a + b, 0);
    const prompt = buildUserPrompt({
      transcript: rendered.text,
      project: episode.project,
      title: episode.title ? kb.redactor(episode.title).text : undefined,
      known: knownCards(cards, episode.project),
      signals,
      maxItems: kb.config.distill.maxItemsPerSession,
    });
    const extraction = await options.provider.extract({
      system: SYSTEM_PROMPT,
      prompt,
      key: `${episode.source}:${episode.id}`,
    });
    const verified = verifyExtraction(extraction.items, {
      episode,
      rendered,
      signals,
      actor,
      maxItems: kb.config.distill.maxItemsPerSession,
    });
    candidates.push(...verified.candidates);
    report.dropped.push(...verified.dropped);
  }

  const touched = new Map<string, Card>();
  const working = () => [...cards.filter((c) => !touched.has(c.id)), ...touched.values()];
  let created = 0;
  let merged = 0;

  for (const candidate of candidates) {
    report.redactions += redactCandidate(candidate, kb.redactor);
    const decision = resolveSameAs(candidate, working()) ?? decide(candidate, working());
    if (decision.action === "suppress") {
      report.suppressed++;
      if (!options.dryRun) {
        await kb.ledger.append({
          t: "learned",
          at: now.toISOString(),
          id: decision.target.id,
          action: "suppressed",
          source: episode.source,
          session: episode.id,
        });
      }
      continue;
    }
    let card: Card;
    let action: "created" | "merged" | "confirmed";
    if (decision.action === "merge") {
      card = observeAgain(decision.target, candidate.evidence[0]!, kb.policy, now);
      action = "merged";
      merged++;
      if (!report.merged.includes(card.id)) report.merged.push(card.id);
    } else {
      const id = await uniqueId(kb, candidate, working());
      card = createCard(
        {
          id,
          kind: candidate.kind,
          title: candidate.title,
          summary: candidate.summary,
          when: candidate.when,
          body: candidate.body,
          scope: kb.scope,
          project: candidate.general ? undefined : episode.project,
          tags: candidate.tags,
          evidence: candidate.evidence,
        },
        kb.policy,
        now,
      );
      action = "created";
      created++;
      report.created.push(card.id);
    }
    if (candidate.trust === "confirmed" && candidate.confirmedBy) {
      const before = card.trust;
      card = confirm(
        card,
        {
          by: candidate.confirmedBy,
          at: now.toISOString(),
          via: candidate.confirmedVia ?? "session",
        },
        kb.policy,
        now,
      );
      if (before !== card.trust && !report.confirmed.includes(card.id)) {
        report.confirmed.push(card.id);
        if (action === "merged") action = "confirmed";
      }
    }
    touched.set(card.id, card);
    if (!options.dryRun) {
      await kb.ledger.append({
        t: "learned",
        at: now.toISOString(),
        id: card.id,
        action,
        source: episode.source,
        session: episode.id,
      });
    }
  }

  await recordUse(kb, episode, signals, cards, options, now);
  return { cards: [...touched.values()], created, merged };
}

async function uniqueId(kb: KnowledgeBase, candidate: Candidate, cards: Card[]): Promise<string> {
  const taken = new Set(cards.map((c) => c.id));
  const id = await kb.newId(candidate.kind, candidate.title, candidate.tags);
  if (!taken.has(id)) return id;
  for (let n = 2; ; n++) if (!taken.has(`${id}-${n}`)) return `${id}-${n}`;
}

/** Knowledge looked up during the session, and whether the person approved or corrected afterwards. */
async function recordUse(
  kb: KnowledgeBase,
  episode: Episode,
  signals: Signal[],
  cards: Card[],
  options: LearnOptions,
  now: Date,
): Promise<void> {
  if (options.dryRun) return;
  const known = new Set(cards.map((c) => c.id));
  const seen = new Set<string>();
  const versions = new Map(cards.map((c) => [c.id, c.version]));
  for (const use of followUps(episode, signals)) {
    if (!known.has(use.id) || seen.has(use.id)) continue;
    seen.add(use.id);
    await kb.ledger.append({
      t: "session_use",
      at: episode.endedAt ?? now.toISOString(),
      id: use.id,
      session: episode.id,
      source: episode.source,
      followedBy: use.followedBy,
      version: versions.get(use.id)!,
    });
  }
}

/**
 * The model may say an item restates a known card. Believe it only if that
 * card exists and is of the same kind; otherwise fall back to similarity.
 */
function resolveSameAs(candidate: Candidate, cards: Card[]): MergeDecision | undefined {
  if (!candidate.sameAs) return undefined;
  const target = cards.find((c) => c.id === candidate.sameAs && c.kind === candidate.kind);
  if (!target) return undefined;
  if (target.trust === "rejected") return { action: "suppress", target, score: 1 };
  return { action: "merge", target, score: 1 };
}

/** Cards the model should know about: same project first, then most recently updated. */
function knownCards(cards: Card[], project: string | undefined): KnownCard[] {
  return cards
    .filter((c) => c.trust !== "rejected")
    .sort(
      (a, b) =>
        Number(b.project === project) - Number(a.project === project) ||
        b.updated.localeCompare(a.updated),
    )
    .slice(0, 150)
    .map((c) => ({ id: c.id, kind: c.kind, title: c.title }));
}
