/**
 * An *episode* is one working session, normalised across agent tools. Adapters
 * turn Claude Code transcripts, Codex rollouts or your own server-side traces
 * into episodes; everything downstream only sees this shape.
 *
 * The same shape is the public import format (see docs/episode-format.md), so
 * any agent platform can feed tacitly by writing JSON Lines.
 */
import { z } from "zod";

export const ToolCallSchema = z.object({
  id: z.string().default(""),
  name: z.string(),
  input: z.string().default(""),
  output: z.string().optional(),
  status: z.enum(["ok", "error", "unknown"]).default("unknown"),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

export const FeedbackSchema = z.object({
  rating: z.enum(["up", "down"]),
  by: z.string().optional(),
  note: z.string().optional(),
});
export type Feedback = z.infer<typeof FeedbackSchema>;

export const TurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().default(""),
  tools: z.array(ToolCallSchema).default([]),
  at: z.string().optional(),
  feedback: z.array(FeedbackSchema).default([]),
});
export type TurnInput = z.input<typeof TurnSchema>;

export interface Turn extends z.infer<typeof TurnSchema> {
  /** Position in the episode, starting at 1. Evidence refers to it. */
  index: number;
}

export const EpisodeSchema = z.object({
  id: z.string().min(1),
  source: z.string().default("jsonl"),
  project: z.string().optional(),
  user: z.string().optional(),
  title: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  turns: z.array(TurnSchema),
});

export interface Episode {
  id: string;
  source: string;
  project?: string | undefined;
  user?: string | undefined;
  title?: string | undefined;
  startedAt?: string | undefined;
  endedAt?: string | undefined;
  turns: Turn[];
}

export interface EpisodeRef {
  source: string;
  id: string;
  path: string;
  /** Changes when the underlying data changes; used to skip processed sessions. */
  fingerprint: string;
  modifiedAt: Date;
}

export interface ListOptions {
  since?: Date | undefined;
  /** Project directory basename or absolute path. */
  project?: string | undefined;
}

export interface SourceAdapter {
  readonly name: string;
  list(options: ListOptions): AsyncIterable<EpisodeRef>;
  load(ref: EpisodeRef): Promise<Episode[]>;
}

export function finalizeTurns(turns: Omit<Turn, "index">[]): Turn[] {
  return turns
    .filter((t) => t.text.trim().length > 0 || t.tools.length > 0 || t.feedback.length > 0)
    .map((t, i) => ({ ...t, index: i + 1 }));
}

export function parseEpisode(value: unknown): Episode {
  const parsed = EpisodeSchema.parse(value);
  return { ...parsed, turns: finalizeTurns(parsed.turns) };
}

/** Compact a tool input for display: prefer the field that says what was done. */
export function describeToolInput(input: unknown, max = 400): string {
  if (input == null) return "";
  if (typeof input === "string") return clipText(input, max);
  if (typeof input === "object") {
    const obj = input as Record<string, unknown>;
    for (const key of ["command", "cmd", "query", "sql", "pattern", "url", "file_path", "path"]) {
      const v = obj[key];
      if (typeof v === "string" && v.trim()) {
        const extra = Object.keys(obj).filter((k) => k !== key).length;
        return clipText(extra ? `${key}=${v} (+${extra} more)` : `${key}=${v}`, max);
      }
    }
    try {
      return clipText(JSON.stringify(obj), max);
    } catch {
      return "";
    }
  }
  return clipText(String(input), max);
}

export function clipText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
