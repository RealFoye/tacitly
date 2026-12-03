/**
 * Render an episode as a compact, numbered transcript for a model to read.
 * Turn numbers are stable so extracted evidence can point back at them.
 *
 * When a session is longer than the budget, turns are dropped from the middle
 * with an explicit marker; turns that carry signals are always kept.
 */
import type { Redactor } from "../core/redact.js";
import { clipText, type Episode, type Turn } from "./episode.js";

export interface RenderOptions {
  maxChars: number;
  /** Turn indexes that must survive trimming (signals). */
  keep?: Set<number>;
  redactor?: Redactor;
}

export interface RenderedEpisode {
  text: string;
  /** Rendered (and redacted) text of every turn that was included, by index. */
  turns: Map<number, string>;
  omittedTurns: number;
  findings: Record<string, number>;
}

function renderTurn(turn: Turn): string {
  const limit = turn.role === "user" ? 1500 : 900;
  const lines = [`[T${turn.index} ${turn.role}] ${clipText(turn.text, limit)}`.trimEnd()];
  for (const tool of turn.tools) {
    const status = tool.status === "error" ? "ERROR" : tool.status === "ok" ? "ok" : "?";
    let line = `  -> ${tool.name}(${clipText(tool.input, 240)}) => ${status}`;
    if (tool.status === "error" && tool.output) line += `: ${clipText(tool.output, 300)}`;
    lines.push(line);
  }
  for (const fb of turn.feedback) {
    lines.push(`  [feedback ${fb.rating}${fb.note ? `: ${clipText(fb.note, 200)}` : ""}]`);
  }
  return lines.join("\n");
}

export function renderEpisode(episode: Episode, options: RenderOptions): RenderedEpisode {
  const findings: Record<string, number> = {};
  const rendered = episode.turns.map((turn) => {
    let text = renderTurn(turn);
    if (options.redactor) {
      const r = options.redactor(text);
      text = r.text;
      for (const [k, v] of Object.entries(r.findings)) findings[k] = (findings[k] ?? 0) + v;
    }
    return { index: turn.index, text };
  });

  const total = rendered.reduce((n, r) => n + r.text.length + 1, 0);
  let included = rendered;
  if (total > options.maxChars) {
    const byIndex = new Map(rendered.map((r) => [r.index, r]));
    // Priority: the opening request, the end of the session (where outcomes
    // and approvals are), turns with signals, then the second turn.
    const priority = [
      rendered[0]?.index,
      ...rendered
        .slice(-6)
        .reverse()
        .map((r) => r.index),
      ...[...(options.keep ?? [])].sort((a, b) => a - b),
      rendered[1]?.index,
    ].filter((i): i is number => i !== undefined && byIndex.has(i));
    // Leave room for the "turns omitted" markers.
    let budget = Math.floor(options.maxChars * 0.97);
    const chosen = new Set<number>();
    for (const index of priority) {
      const r = byIndex.get(index)!;
      if (chosen.has(index) || budget - r.text.length <= 0) continue;
      chosen.add(index);
      budget -= r.text.length + 1;
    }
    // Fill remaining budget from the end backwards: later turns hold outcomes.
    for (const r of [...rendered].reverse()) {
      if (chosen.has(r.index)) continue;
      if (budget - r.text.length <= 0) continue;
      chosen.add(r.index);
      budget -= r.text.length + 1;
    }
    included = rendered.filter((r) => chosen.has(r.index));
  }

  const parts: string[] = [];
  let previous = 0;
  for (const r of included) {
    if (r.index > previous + 1) parts.push(`[... ${r.index - previous - 1} turns omitted ...]`);
    parts.push(r.text);
    previous = r.index;
  }
  const last = episode.turns.length;
  if (last > previous) parts.push(`[... ${last - previous} turns omitted ...]`);

  return {
    text: parts.join("\n"),
    turns: new Map(included.map((r) => [r.index, r.text])),
    omittedTurns: episode.turns.length - included.length,
    findings,
  };
}
