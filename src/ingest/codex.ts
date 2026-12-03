/**
 * OpenAI Codex CLI stores sessions as JSON Lines "rollouts" under
 * ~/.codex/sessions/YYYY/MM/DD/. Each line has a `type` and a `payload`.
 *
 * Tool success is not reported uniformly, so status is inferred from exit
 * codes in the output when present and left `unknown` otherwise.
 */
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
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

export const DEFAULT_CODEX_DIR = "~/.codex/sessions";

type Json = Record<string, unknown>;

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((b) => (b && typeof b === "object" ? (b as Json).text : undefined))
      .filter((t): t is string => typeof t === "string")
      .join("\n");
  }
  if (output && typeof output === "object") {
    const o = output as Json;
    if (typeof o.output === "string") return o.output;
    try {
      return JSON.stringify(o);
    } catch {
      return "";
    }
  }
  return "";
}

export function inferStatus(text: string): ToolCall["status"] {
  const code =
    /"exit_code"\s*:\s*(-?\d+)/.exec(text) ??
    /Process exited with code (-?\d+)/.exec(text) ??
    /Exit code:\s*(-?\d+)/i.exec(text);
  if (code) return code[1] === "0" ? "ok" : "error";
  if (/^(error|fatal|traceback)\b/im.test(text.slice(0, 200))) return "error";
  return "unknown";
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content
    .map((b) => (b && typeof b === "object" ? (b as Json).text : undefined))
    .filter((t): t is string => typeof t === "string")
    .join("\n");
}

export function parseCodexRollout(text: string, fallbackId: string): Episode {
  const turns: Omit<Turn, "index">[] = [];
  const tools = new Map<string, ToolCall>();
  let id: string | undefined;
  let cwd: string | undefined;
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
    const payload = o.payload as Json | undefined;
    if (!payload || typeof payload !== "object") continue;
    const at = typeof o.timestamp === "string" ? o.timestamp : undefined;
    if (o.type === "session_meta") {
      if (typeof payload.id === "string") id ??= payload.id;
      if (typeof payload.cwd === "string") cwd ??= payload.cwd;
      continue;
    }
    if (o.type !== "response_item") continue;
    if (at) {
      startedAt ??= at;
      endedAt = at;
    }
    switch (payload.type) {
      case "message": {
        const role = payload.role;
        const raw = contentText(payload.content);
        if (role === "user") {
          const words = humanText(raw);
          if (!words) break;
          const turn = current("user", at);
          turn.text = turn.text ? `${turn.text}\n${words}` : words;
        } else if (role === "assistant" && raw.trim()) {
          const turn = current("assistant", at);
          turn.text = turn.text ? `${turn.text}\n${raw.trim()}` : raw.trim();
        }
        break;
      }
      case "function_call":
      case "custom_tool_call": {
        let input: unknown = payload.type === "function_call" ? payload.arguments : payload.input;
        if (typeof input === "string") {
          try {
            input = JSON.parse(input);
          } catch {
            // free-form input; keep the string
          }
        }
        const call: ToolCall = {
          id: String(payload.call_id ?? ""),
          name: String(payload.name ?? "tool"),
          input: describeToolInput(input),
          status: "unknown",
        };
        if (call.id) tools.set(call.id, call);
        current("assistant", at).tools.push(call);
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const call = tools.get(String(payload.call_id ?? ""));
        if (!call) break;
        const out = outputText(payload.output);
        call.output = clipText(out, 600);
        call.status = inferStatus(out);
        break;
      }
      default:
        break;
    }
  }

  return {
    id: id ?? fallbackId,
    source: "codex",
    project: cwd ? basename(cwd) : undefined,
    startedAt,
    endedAt,
    turns: finalizeTurns(turns),
  };
}

export class CodexSource implements SourceAdapter {
  readonly name = "codex";
  constructor(private readonly root: string = DEFAULT_CODEX_DIR) {}

  async *list(options: ListOptions): AsyncIterable<EpisodeRef> {
    const root = resolve(expandHome(this.root));
    for await (const file of walkFiles(root, [".jsonl"], { maxDepth: 4 })) {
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
    const episode = parseCodexRollout(await readFile(ref.path, "utf8"), ref.id);
    return [episode];
  }
}
