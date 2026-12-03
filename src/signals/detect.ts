/**
 * Deterministic signals: cheap, explainable cues that a person approved,
 * corrected, or asked the agent to remember something. They work without a
 * model, guide the model when one is used, and gate trust: a model may claim
 * that the user confirmed an item, but tacitly only believes it when a
 * confirmation signal actually appears in the transcript.
 *
 * Patterns cover English and Chinese. They favour precision over recall.
 */

import type { PathOutcome, SignalKind } from "../core/types.js";
import type { Episode, Turn } from "../ingest/episode.js";

export interface Signal {
  kind: SignalKind;
  turn: number;
  text?: string;
  detail?: Record<string, string>;
}

const POSITIVE_EN =
  /\b(works( now| great| perfectly)?|worked|perfect|great|awesome|excellent|thanks|thank you|thx|lgtm|looks good|that'?s it|exactly|nice|ship it|well done|good job)\b/gi;
const POSITIVE_ZH =
  /(可以了|好了|成功了|没问题|完美|搞定|谢谢|多谢|对了|行了|不错|很好|正确|就是这样|可以的|通过了|没毛病|好的，?可以|太好了)/g;
const NEGATIVE_EN =
  /\b(but|however|still|not|no|doesn'?t|didn'?t|isn'?t|won'?t|wrong|error|fail(s|ed)?|broken|instead)\b/i;
const NEGATIVE_ZH = /(但是|不过|还是|没有|不行|不对|错|失败|报错|有问题|不能|无法)/;

const CORRECTION_START_EN =
  /^\s*(no\b|nope\b|wrong\b|that'?s (not|wrong)|not (quite|right|what)|actually,?\s|instead\b|don'?t\b|stop\b|you (should|shouldn'?t)|why did you|undo\b|revert\b)/i;
const CORRECTION_ANY_EN =
  /\b(should (be|have)|instead of|use [\w.-]+ instead|not [\w.-]+ but|that'?s not (right|correct|it))\b/i;
const CORRECTION_START_ZH = /^\s*(不是|不对|错了|不要|别|停|你应该|应该是|为什么|撤销|回滚)/;
const CORRECTION_ANY_ZH =
  /(不是.{1,40}?(而是|[，,]\s*是|[，,]\s*用)|应该用|应该是|用错了|搞错了|不对|错了)/;

/** Unmistakable requests to remember something for the future. */
const MEMORY_STRONG_EN =
  /(\bremember (that|to)\b|\bremember:|\bfrom now on\b|\bgoing forward,|\bby default,? (use|we|i)\b|\bdon'?t ever\b|\bmake sure to always\b)/i;
const MEMORY_STRONG_ZH =
  /(记住|请记得|从现在开始|从今以后|(以后|今后|往后).{0,20}?(都|一律|统一|默认|不要|别|请|记得|每次)|默认(用|使用|走|选)|永远不要|不要再|别再)/;
/** Rule-like phrasing that also shows up inside ordinary task descriptions. */
const MEMORY_WEAK_EN =
  /(\balways (use|run|do|prefer|ask|check)\b|\bnever (use|run|do|commit|push|delete)\b)/i;
const MEMORY_WEAK_ZH = /(每次都(要|先|用)|一律|务必)/;

const KNOWLEDGE_TOOL = /(^|__|\.)(search_knowledge|get_knowledge)$/;

export function isConfirmation(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 200) return false;
  const positives = [...t.matchAll(POSITIVE_EN), ...t.matchAll(POSITIVE_ZH)];
  if (positives.length === 0) return false;
  const rest = t.replace(POSITIVE_EN, " ").replace(POSITIVE_ZH, " ");
  if (NEGATIVE_EN.test(rest) || NEGATIVE_ZH.test(rest)) return false;
  // Long messages with a "thanks" usually carry a new request ("thanks, now
  // add tests"). Accept them only when the approval comes first and what
  // follows is not another request.
  if (t.length > 60) {
    const first = positives.reduce((min, m) => Math.min(min, m.index ?? 0), t.length);
    if (first > 10) return false;
    const afterFirstSentence = t
      .split(/(?<=[.!。！？?\n])/)
      .slice(1)
      .join(" ");
    if (NEW_REQUEST.test(afterFirstSentence)) return false;
  }
  return true;
}

const NEW_REQUEST =
  /\b(please|can you|could you|now|next|also|then|add|change|make|fix|write|rewrite|implement|create|update)\b|请|帮我|再|接下来|然后|另外|还要/i;

export function isCorrection(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    CORRECTION_START_EN.test(t) ||
    CORRECTION_START_ZH.test(t) ||
    CORRECTION_ANY_EN.test(t) ||
    CORRECTION_ANY_ZH.test(t)
  );
}

export function memoryStrength(text: string): "strong" | "weak" | null {
  if (MEMORY_STRONG_EN.test(text) || MEMORY_STRONG_ZH.test(text)) return "strong";
  if (MEMORY_WEAK_EN.test(text) || MEMORY_WEAK_ZH.test(text)) return "weak";
  return null;
}

export function isExplicitMemory(text: string): boolean {
  return memoryStrength(text) !== null;
}

function knowledgeIds(turn: Turn): string[] {
  const ids = new Set<string>();
  for (const tool of turn.tools) {
    if (!KNOWLEDGE_TOOL.test(tool.name)) continue;
    for (const source of [tool.input, tool.output ?? ""]) {
      for (const m of source.matchAll(/"id"\s*:\s*"([a-z]+-[a-z0-9-]+)"/g)) ids.add(m[1]!);
      for (const m of source.matchAll(/\bid=([a-z]+-[a-z0-9-]+)/g)) ids.add(m[1]!);
    }
  }
  return [...ids];
}

export function detectSignals(episode: Episode): Signal[] {
  const signals: Signal[] = [];
  let sawAssistant = false;
  const failed = new Map<string, { turn: number; output: string }>();

  for (const turn of episode.turns) {
    for (const fb of turn.feedback) {
      signals.push({
        kind: fb.rating === "up" ? "feedback_up" : "feedback_down",
        turn: turn.index,
        ...(fb.note ? { text: fb.note } : {}),
        ...(fb.by ? { detail: { by: fb.by } } : {}),
      });
    }
    if (turn.role === "user") {
      const text = turn.text;
      if (sawAssistant && isConfirmation(text)) {
        signals.push({ kind: "confirmation", turn: turn.index, text });
      } else if (sawAssistant && isCorrection(text)) {
        signals.push({ kind: "correction", turn: turn.index, text });
      }
      if (isExplicitMemory(text)) {
        signals.push({ kind: "explicit_memory", turn: turn.index, text });
      }
      continue;
    }
    sawAssistant = true;
    for (const tool of turn.tools) {
      if (tool.status === "error") {
        failed.set(tool.name, { turn: turn.index, output: tool.output ?? "" });
      } else if (tool.status === "ok" && failed.has(tool.name)) {
        const before = failed.get(tool.name)!;
        failed.delete(tool.name);
        signals.push({
          kind: "failure_recovery",
          turn: turn.index,
          detail: {
            tool: tool.name,
            failedAt: `T${before.turn}`,
            error: before.output.slice(0, 160),
          },
        });
      }
    }
    const ids = knowledgeIds(turn);
    if (ids.length) {
      signals.push({
        kind: "knowledge_retrieved",
        turn: turn.index,
        detail: { ids: ids.join(",") },
      });
    }
  }
  return signals;
}

export type FollowUp = "confirmation" | "correction" | "success" | "failure" | "nothing";

/**
 * How the work went after `turn`, judged without asking anyone. The window
 * ends at the person's next message.
 *
 * - The person's reaction wins: approval or a thumbs-up → `success`;
 *   a correction or a thumbs-down → `failure`.
 * - Otherwise the tools decide ("silent success"): if the last tool call in
 *   the window succeeded, the path worked; if it failed, it did not.
 * - No reaction and no tool calls → `unknown`.
 */
export function outcomeAfter(episode: Episode, signals: Signal[], turn: number): PathOutcome {
  return classify(episode, signals, turn).outcome;
}

function classify(
  episode: Episode,
  signals: Signal[],
  turn: number,
): { outcome: PathOutcome; followedBy: FollowUp } {
  const nextUser = episode.turns.find((t) => t.role === "user" && t.index > turn);
  const boundary = nextUser?.index ?? Number.POSITIVE_INFINITY;
  const isFeedback = (k: SignalKind) => k === "feedback_up" || k === "feedback_down";
  const reaction = signals.filter(
    (s) => (s.turn > turn && s.turn <= boundary) || (s.turn === turn && isFeedback(s.kind)),
  );
  if (reaction.some((s) => s.kind === "correction" || s.kind === "feedback_down")) {
    return { outcome: "failure", followedBy: "correction" };
  }
  if (reaction.some((s) => s.kind === "confirmation" || s.kind === "feedback_up")) {
    return { outcome: "success", followedBy: "confirmation" };
  }
  const tools = episode.turns
    .filter((t) => t.role === "assistant" && t.index >= turn && t.index < boundary)
    .flatMap((t) => t.tools)
    .filter((t) => t.status !== "unknown");
  const last = tools[tools.length - 1];
  if (!last) return { outcome: "unknown", followedBy: "nothing" };
  return last.status === "ok"
    ? { outcome: "success", followedBy: "success" }
    : { outcome: "failure", followedBy: "failure" };
}

/**
 * What happened after each knowledge lookup: did the person approve or
 * correct, or did the work silently succeed or fail? Correlational, but it is
 * how knowledge proves itself without anyone clicking anything.
 */
export function followUps(
  episode: Episode,
  signals: Signal[],
): { id: string; followedBy: FollowUp }[] {
  const out: { id: string; followedBy: FollowUp }[] = [];
  for (const s of signals) {
    if (s.kind !== "knowledge_retrieved") continue;
    const { followedBy } = classify(episode, signals, s.turn);
    for (const id of (s.detail?.ids ?? "").split(",").filter(Boolean)) {
      out.push({ id, followedBy });
    }
  }
  return out;
}

/** Whether a positive human signal appears after the given turn. */
export function confirmedAfter(signals: Signal[], turn: number): Signal | undefined {
  return signals.find(
    (s) => s.turn >= turn && (s.kind === "confirmation" || s.kind === "feedback_up"),
  );
}
