/**
 * Model-free extraction. Only one thing is safe to learn without a model:
 * what a person explicitly asked the agent to remember. Unmistakable requests
 * ("remember…", "from now on…", "以后一律…") are the person's own words and
 * start as `confirmed`. Rule-like phrasing that also appears inside ordinary
 * task descriptions ("always use…") starts as `observed` and waits for review.
 */
import { clip, squash } from "../core/text.js";
import type { Episode } from "../ingest/episode.js";
import { isExplicitMemory, memoryStrength, type Signal } from "../signals/detect.js";
import { type Candidate, LIMITS } from "./candidate.js";

const SENTENCE_SPLIT = /(?<=[。！？!?；;\n])|(?<=\.)\s+/;
const QUESTION =
  /[?？]\s*$|^\s*(can|could|would|will|should|do|does|is|are) (you|we|i)\b|^\s*(能不能|可不可以|是否|要不要)/i;

export function memoryStatements(text: string): string[] {
  return text
    .split(SENTENCE_SPLIT)
    .map((s) => squash(s))
    .filter((s) => s.length >= 6 && s.length <= 400)
    .filter((s) => !s.includes("[pasted content omitted]"))
    .filter((s) => isExplicitMemory(s) && !QUESTION.test(s));
}

export function extractByRules(episode: Episode, signals: Signal[], actor: string): Candidate[] {
  const out: Candidate[] = [];
  const at = episode.endedAt ?? new Date().toISOString();
  for (const signal of signals) {
    if (signal.kind !== "explicit_memory" || !signal.text) continue;
    for (const statement of memoryStatements(signal.text).slice(0, 2)) {
      const by = episode.user ?? actor;
      const strong = memoryStrength(statement) === "strong";
      out.push({
        kind: "preference",
        title: clip(statement, Math.min(80, LIMITS.title)),
        summary: clip(statement, LIMITS.summary),
        body: clip(statement, 1000),
        tags: [],
        general: false,
        trust: strong ? "confirmed" : "observed",
        confirmedBy: strong ? by : undefined,
        confirmedVia: strong ? "session" : undefined,
        evidence: [
          {
            source: episode.source,
            session: episode.id,
            at,
            signal: "explicit_memory",
            quote: clip(statement, LIMITS.quote),
          },
        ],
        origin: "rule",
      });
    }
  }
  return out;
}
