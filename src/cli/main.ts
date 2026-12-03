import { readFileSync } from "node:fs";
import { CardFormatError } from "../core/card.js";
import { KbError } from "../core/kb.js";
import { ProviderError } from "../distill/providers/types.js";
import {
  doctorCommand,
  initCommand,
  maintainCommand,
  serveCommand,
  statsCommand,
} from "./commands/admin.js";
import {
  acceptCommand,
  confirmCommand,
  editCommand,
  listCommand,
  rejectCommand,
  reviewCommand,
  searchCommand,
  showCommand,
} from "./commands/cards.js";
import { LEARN_HELP, learnCommand } from "./commands/learn.js";
import { EXPORT_HELP, exportCommand, promoteCommand } from "./commands/publish.js";
import { c, err, out, UsageError } from "./ui.js";

const HELP = `${c.bold("tacitly")} — turn what your agents learn tacitly into knowledge your team can trust.

Usage: tacitly <command> [options]

Learn
  init [dir] [--team]       create a knowledge base (default: ~/.tacitly/kb)
  learn                     distill recent agent sessions into candidate cards
  review [id...]            accept, reject, edit or confirm candidates interactively

Inspect
  inbox                     list candidates waiting for review
  list [--kind] [--status]  list cards
  show <id>                 show one card
  search <query>            search like an agent would
  stats                     what was learned, what is used, what helps

Curate
  accept <id...>            mark reviewed and activate
  reject <id...>            reject (kept so the idea is not learned again)
  confirm <id...>           vouch that a card works (does not review its text)
  edit <id> [--reviewed]    edit in $EDITOR; changed wording resets trust
  maintain                  apply review dates and outcomes; find duplicates
  promote <id...> --to DIR  share personal knowledge with a team knowledge base

Use
  serve                     MCP server over stdio for Claude Code, Codex, Cursor, ...
  export skills --out DIR   write procedures as Agent Skills (SKILL.md)
  export agents-md          keep a managed block in AGENTS.md / CLAUDE.md

  doctor                    check setup
  help <command>            details for a command

Every command accepts --kb <dir> (repeatable where it makes sense).
Docs: https://github.com/RealFoye/tacitly`;

function version(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as {
      version: string;
    };
    return pkg.version;
  } catch {
    return "unknown";
  }
}

const COMMANDS: Record<string, (argv: string[]) => Promise<number>> = {
  init: initCommand,
  learn: learnCommand,
  review: reviewCommand,
  inbox: (argv) => listCommand(argv, "candidate"),
  list: (argv) => listCommand(argv),
  show: showCommand,
  search: searchCommand,
  stats: statsCommand,
  accept: acceptCommand,
  reject: rejectCommand,
  confirm: confirmCommand,
  edit: editCommand,
  maintain: maintainCommand,
  promote: promoteCommand,
  serve: serveCommand,
  export: exportCommand,
  doctor: doctorCommand,
};

const DETAILED_HELP: Record<string, string> = {
  learn: LEARN_HELP,
  export: EXPORT_HELP,
};

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    const topic = rest[0];
    out(topic && DETAILED_HELP[topic] ? DETAILED_HELP[topic] : HELP);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    out(version());
    return 0;
  }
  const run = COMMANDS[command];
  if (!run) {
    err(`Unknown command "${command}". Run ${c.bold("tacitly help")}.`);
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    out(DETAILED_HELP[command] ?? HELP);
    return 0;
  }
  try {
    return await run(rest);
  } catch (e) {
    const error = e as Error & { code?: string };
    if (
      e instanceof UsageError ||
      e instanceof KbError ||
      e instanceof ProviderError ||
      e instanceof CardFormatError ||
      error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ||
      error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" ||
      error.code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL"
    ) {
      err(c.red(error.message));
      return 2;
    }
    throw e;
  }
}
