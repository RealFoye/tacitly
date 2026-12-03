import { resolve } from "node:path";
import { defaultKbDir, expandHome, KnowledgeBase } from "../core/kb.js";
import { atLeast, isTrust, type Trust } from "../core/types.js";
import { AnthropicProvider, type Effort } from "../distill/providers/anthropic.js";
import { CommandProvider } from "../distill/providers/command.js";
import { ReplayProvider } from "../distill/providers/replay.js";
import type { ExtractionProvider } from "../distill/providers/types.js";
import { ClaudeCodeSource, DEFAULT_CLAUDE_CODE_DIR } from "../ingest/claude-code.js";
import { CodexSource, DEFAULT_CODEX_DIR } from "../ingest/codex.js";
import type { SourceAdapter } from "../ingest/episode.js";
import { JsonlSource } from "../ingest/jsonl.js";
import { UsageError } from "./ui.js";

export function kbDirs(flag: string[] | undefined): string[] {
  if (flag?.length) return flag.map((d) => resolve(expandHome(d)));
  return [defaultKbDir()];
}

export async function openKb(flag: string[] | undefined): Promise<KnowledgeBase> {
  return KnowledgeBase.open(kbDirs(flag)[0]!);
}

export async function openKbs(flag: string[] | undefined): Promise<KnowledgeBase[]> {
  return Promise.all(kbDirs(flag).map((d) => KnowledgeBase.open(d)));
}

export interface ProviderFlags {
  llm?: boolean;
  provider?: string;
  model?: string;
  effort?: string;
  command?: string;
  replay?: string;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function makeProvider(kb: KnowledgeBase, flags: ProviderFlags): ExtractionProvider | null {
  if (flags.llm === false) return null;
  const cfg = kb.config.distill;
  const name = flags.provider ?? cfg.provider;
  switch (name) {
    case "none":
      return null;
    case "anthropic": {
      const effort = flags.effort ?? cfg.effort;
      if (!EFFORTS.includes(effort))
        throw new UsageError(`--effort must be one of ${EFFORTS.join(", ")}`);
      return new AnthropicProvider({ model: flags.model ?? cfg.model, effort: effort as Effort });
    }
    case "command": {
      const command = flags.command ?? cfg.command;
      if (!command) {
        throw new UsageError(
          'The command provider needs --command "<cli that reads a prompt on stdin>"',
        );
      }
      return new CommandProvider({ command });
    }
    case "replay": {
      const file = flags.replay ?? cfg.replayFile;
      if (!file) throw new UsageError("The replay provider needs --replay <file>");
      return new ReplayProvider(resolve(expandHome(file)));
    }
    default:
      throw new UsageError(`Unknown provider "${name}". Use anthropic, command, replay or none.`);
  }
}

export function makeSources(
  kb: KnowledgeBase,
  requested: string[] | undefined,
  paths: string[] | undefined,
): SourceAdapter[] {
  const cfg = kb.config.sources;
  const names = requested?.length
    ? requested
    : [
        ...(cfg["claude-code"]?.enabled ? ["claude-code"] : []),
        ...(cfg.codex?.enabled ? ["codex"] : []),
        ...((cfg.jsonl?.paths?.length ?? 0) > 0 ? ["jsonl"] : []),
      ];
  if (paths?.length && !names.includes("jsonl")) names.push("jsonl");
  const sources: SourceAdapter[] = [];
  for (const name of names) {
    if (name === "claude-code") {
      sources.push(new ClaudeCodeSource(cfg["claude-code"]?.dir ?? DEFAULT_CLAUDE_CODE_DIR));
    } else if (name === "codex") {
      sources.push(new CodexSource(cfg.codex?.dir ?? DEFAULT_CODEX_DIR));
    } else if (name === "jsonl") {
      const all = [...(paths ?? []), ...(requested?.length ? [] : (cfg.jsonl?.paths ?? []))];
      if (!all.length) throw new UsageError("--source jsonl needs --path <file or directory>");
      sources.push(new JsonlSource(all));
    } else {
      throw new UsageError(`Unknown source "${name}". Use claude-code, codex or jsonl.`);
    }
  }
  if (!sources.length) {
    throw new UsageError("No sources enabled. Pass --source, or enable one in tacitly.json.");
  }
  return sources;
}

export function parseTrust(value: string | undefined, fallback: Trust): Trust {
  if (value === undefined) return fallback;
  if (!isTrust(value) || value === "rejected") {
    throw new UsageError("--min-trust must be observed, confirmed or reviewed");
  }
  return value;
}

export { atLeast };
