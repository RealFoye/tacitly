/**
 * Claude Code stores each session as JSON Lines under
 * ~/.claude/projects/<encoded working directory>/<session id>.jsonl.
 *
 * Only top-level session files are read; sub-agent transcripts are skipped.
 * The format is internal to Claude Code and evolves, so parsing is defensive:
 * unknown line types are ignored and malformed lines are skipped.
 */
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { expandHome } from "../core/kb.js";
import {
  clipText,
  describeToolInput,
  type Episode,
  type EpisodeRef,
  finalizeTurns,
  type ListOptions,
  type SourceAdapter,
  type ToolCall,
  type Turn,
} from "./episode.js";
import { fileFingerprint, humanText, walkFiles } from "./fs.js";

export const DEFAULT_CLAUDE_CODE_DIR = "~/.claude/projects";

type Json = Record<string, unknown>;

function encodePath(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, "-");
}

function matchesProject(encodedDir: string, project: string): boolean {
  const encoded = encodePath(project);
  return project.includes("/") || project.includes("\\")
    ? encodedDir === encoded
    : encodedDir.endsWith(`-${encoded}`) || encodedDir === encoded;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && (b as Json).type === "text" ? (b as Json).text : ""))
    .filter((t): t is string => typeof t === "string")
    .join("\n");
}

export function parseClaudeCodeTranscript(text: string, fallbackId: string): Episode {
  const turns: Omit<Turn, "index">[] = [];
  const tools = new Map<string, ToolCall>();
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let title: string | undefined;
  let startedAt: string | undefined;
  let endedAt: string | undefined;

  const current = (role: "user" | "assistant", at?: string) => {
    const last = turns[turns.length - 1];
    if (last && last.role === role) return last;
    const turn: Omit<Turn, "index"> = { role, text: "", tools: [], feedback: [], at };
    turns.push(turn);
    return turn;
  };

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o: Json;
    try {
      o = JSON.parse(line) as Json;
    } catch {
      continue;
    }
    const type = o.type;
    if (type === "custom-title" && typeof o.customTitle === "string") title = o.customTitle;
    if (type !== "user" && type !== "assistant") continue;
    if (o.isSidechain === true || o.isMeta === true || o.isCompactSummary === true) continue;
    if (o.isVisibleInTranscriptOnly === true || o.isApiErrorMessage === true) continue;
    if (typeof o.sessionId === "string") sessionId ??= o.sessionId;
    if (typeof o.cwd === "string") cwd ??= o.cwd;
    const at = typeof o.timestamp === "string" ? o.timestamp : undefined;
    if (at) {
      startedAt ??= at;
      endedAt = at;
    }
    const message = o.message as Json | undefined;
    if (!message || typeof message !== "object") continue;
    const content = message.content;

    if (type === "user") {
      if (message.role !== "user") continue;
      const origin = o.origin as Json | undefined;
      const fromHuman = !origin || origin.kind === "human";
      if (Array.isArray(content)) {
        for (const block of content as Json[]) {
          if (block?.type !== "tool_result") continue;
          const call = tools.get(String(block.tool_use_id ?? ""));
          if (!call) continue;
          call.output = clipText(textOf(block.content), 600);
          call.status = block.is_error === true ? "error" : "ok";
        }
      }
      if (!fromHuman) continue;
      const words = humanText(textOf(content));
      if (!words) continue;
      const turn = current("user", at);
      turn.text = turn.text ? `${turn.text}\n${words}` : words;
    } else {
      if (!Array.isArray(content)) continue;
      for (const block of content as Json[]) {
        if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
          const turn = current("assistant", at);
          turn.text = turn.text ? `${turn.text}\n${block.text.trim()}` : block.text.trim();
        } else if (block?.type === "tool_use") {
          const call: ToolCall = {
            id: String(block.id ?? ""),
            name: String(block.name ?? "tool"),
            input: describeToolInput(block.input),
            status: "unknown",
          };
          if (call.id) tools.set(call.id, call);
          current("assistant", at).tools.push(call);
        }
      }
    }
  }

  return {
    id: sessionId ?? fallbackId,
    source: "claude-code",
    project: cwd ? basename(cwd) : undefined,
    title,
    startedAt,
    endedAt,
    turns: finalizeTurns(turns),
  };
}

export class ClaudeCodeSource implements SourceAdapter {
  readonly name = "claude-code";
  constructor(private readonly root: string = DEFAULT_CLAUDE_CODE_DIR) {}

  async *list(options: ListOptions): AsyncIterable<EpisodeRef> {
    const root = resolve(expandHome(this.root));
    for await (const file of walkFiles(root, [".jsonl"], { maxDepth: 1 })) {
      const projectDir = basename(dirname(file.path));
      if (dirname(dirname(file.path)) !== root) continue;
      if (options.project && !matchesProject(projectDir, options.project)) continue;
      if (options.since && file.modifiedAt < options.since) continue;
      yield {
        source: this.name,
        id: basename(file.path, ".jsonl"),
        path: file.path,
        fingerprint: fileFingerprint(file),
        modifiedAt: file.modifiedAt,
      };
    }
  }

  async load(ref: EpisodeRef): Promise<Episode[]> {
    const text = await readFile(ref.path, "utf8");
    return [parseClaudeCodeTranscript(text, ref.id)];
  }
}
