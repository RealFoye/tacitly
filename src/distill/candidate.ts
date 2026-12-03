import type { Redactor } from "../core/redact.js";
import { clip, normalize, slugify, squash } from "../core/text.js";
import type { Evidence, Kind, SignalKind } from "../core/types.js";
import type { Episode } from "../ingest/episode.js";
import type { RenderedEpisode } from "../ingest/render.js";
import { confirmedAfter, outcomeAfter, type Signal } from "../signals/detect.js";
import type { ExtractedItem } from "./schema.js";

/** A proposed card, before it is merged into a knowledge base. */
export interface Candidate {
  kind: Kind;
  title: string;
  summary: string;
  when?: string | undefined;
  body: string;
  tags: string[];
  general: boolean;
  trust: "observed" | "confirmed";
  /** Who confirmed it, when trust is `confirmed`. */
  confirmedBy?: string | undefined;
  confirmedVia?: "session" | "feedback" | undefined;
  evidence: Evidence[];
  origin: "model" | "rule" | "agent";
  /** Id of an existing card this restates (from the model; verified before use). */
  sameAs?: string | undefined;
}

export interface Dropped {
  title: string;
  reason: string;
}

export const LIMITS = { title: 120, summary: 300, when: 200, body: 8000, quote: 200, tags: 5 };

export function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    const t = slugify(tag, 32) || squash(tag.toLowerCase()).slice(0, 32);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= LIMITS.tags) break;
  }
  return out;
}

function quoteFound(quote: string, turnText: string): boolean {
  const q = normalize(quote);
  if (q.length < 4) return false;
  return normalize(turnText).includes(q);
}

/** Redact every free-text field of a candidate; returns the number of redactions. */
export function redactCandidate(c: Candidate, redactor: Redactor): number {
  let count = 0;
  const run = (text: string) => {
    const r = redactor(text);
    count += Object.values(r.findings).reduce((a, b) => a + b, 0);
    return r.text;
  };
  c.title = run(c.title);
  c.summary = run(c.summary);
  if (c.when) c.when = run(c.when);
  c.body = run(c.body);
  c.tags = c.tags.map(run);
  c.evidence = c.evidence.map((e) => (e.quote ? { ...e, quote: run(e.quote) } : e));
  return count;
}

/**
 * Turn model output into candidates, keeping only items whose evidence can be
 * found verbatim in the transcript the model was shown. A claimed user
 * confirmation counts only if a confirmation signal really follows the
 * evidence.
 */
export function verifyExtraction(
  items: ExtractedItem[],
  context: {
    episode: Episode;
    rendered: RenderedEpisode;
    signals: Signal[];
    actor: string;
    maxItems: number;
  },
): { candidates: Candidate[]; dropped: Dropped[] } {
  const candidates: Candidate[] = [];
  const dropped: Dropped[] = [];
  const signalAt = new Map<number, SignalKind>();
  for (const s of context.signals) {
    if (s.kind === "knowledge_retrieved") continue;
    if (!signalAt.has(s.turn)) signalAt.set(s.turn, s.kind);
  }

  for (const item of items.slice(0, context.maxItems)) {
    const title = clip(squash(item.title), LIMITS.title);
    const body = clip(item.body.trim(), LIMITS.body);
    if (!title || !body) {
      dropped.push({ title: title || "(untitled)", reason: "empty title or body" });
      continue;
    }
    const evidence: Evidence[] = [];
    const verifiedTurns: number[] = [];
    for (const ev of item.evidence) {
      const turnText = context.rendered.turns.get(ev.turn);
      if (!turnText || !quoteFound(ev.quote, turnText)) continue;
      evidence.push({
        source: context.episode.source,
        session: context.episode.id,
        at: context.episode.endedAt ?? new Date().toISOString(),
        signal: signalAt.get(ev.turn) ?? "success",
        quote: clip(squash(ev.quote), LIMITS.quote),
      });
      verifiedTurns.push(ev.turn);
      if (evidence.length >= 3) break;
    }
    if (evidence.length === 0) {
      dropped.push({ title, reason: "evidence not found in transcript" });
      continue;
    }
    const firstTurn = Math.min(...verifiedTurns);
    // Did the path this item describes actually work? Judged from the
    // transcript alone: the person's reaction if any, otherwise the tools.
    const outcome = outcomeAfter(context.episode, context.signals, firstTurn);
    for (const e of evidence) e.outcome = outcome;
    const proof = item.confirmed_by_user ? confirmedAfter(context.signals, firstTurn) : undefined;
    candidates.push({
      kind: item.kind,
      title,
      summary: clip(squash(item.summary), LIMITS.summary),
      when: item.when.trim() ? clip(squash(item.when), LIMITS.when) : undefined,
      body,
      tags: cleanTags(item.tags),
      general: item.general,
      trust: proof ? "confirmed" : "observed",
      confirmedBy: proof ? (proof.detail?.by ?? context.episode.user ?? context.actor) : undefined,
      confirmedVia: proof ? (proof.kind === "feedback_up" ? "feedback" : "session") : undefined,
      evidence: proof
        ? [
            ...evidence,
            {
              source: context.episode.source,
              session: context.episode.id,
              at: context.episode.endedAt ?? new Date().toISOString(),
              signal: proof.kind,
              ...(proof.text ? { quote: clip(squash(proof.text), LIMITS.quote) } : {}),
            },
          ]
        : evidence,
      origin: "model",
      sameAs: item.same_as.trim() || undefined,
    });
  }
  return { candidates, dropped };
}
