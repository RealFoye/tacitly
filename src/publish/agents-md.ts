/**
 * Write a short, managed block of preferences, pitfalls and terms into an
 * instructions file (AGENTS.md, CLAUDE.md, ...). Only the text between the
 * markers is owned by tacitly; everything else in the file is left alone.
 *
 * The block has a size budget: instruction files are read on every turn, so
 * only the highest-value cards make it in. Everything else stays reachable
 * through the MCP server.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { CardUsage } from "../core/ledger.js";
import { atLeast, type Card, type Kind, type Trust, trustRank } from "../core/types.js";
import { bullet } from "./skills.js";

export const BEGIN = "<!-- tacitly:begin -->";
export const END = "<!-- tacitly:end -->";

export interface AgentsMdOptions {
  minTrust: Trust;
  maxChars: number;
  project?: string | undefined;
  usage?: Map<string, CardUsage>;
  heading?: string;
}

const SECTIONS: { kind: Kind; title: string }[] = [
  { kind: "preference", title: "Preferences" },
  { kind: "pitfall", title: "Pitfalls" },
  { kind: "term", title: "Terms" },
  { kind: "clarification", title: "Ask first" },
];

function value(card: Card, usage?: CardUsage): number {
  const confirmers = new Set(
    card.confirmations.filter((c) => c.version === card.version).map((c) => c.by),
  ).size;
  return (
    trustRank(card.trust) * 10 +
    Math.min(confirmers, 5) * 3 +
    Math.min(card.observations, 10) +
    (usage ? usage.helped * 2 - usage.wrong * 3 : 0)
  );
}

export function renderBlock(cards: Card[], options: AgentsMdOptions): string {
  const eligible = cards.filter(
    (c) =>
      c.status === "active" &&
      atLeast(c.trust, options.minTrust) &&
      (!options.project || !c.project || c.project === options.project),
  );
  const header = [
    BEGIN,
    `## ${options.heading ?? "Learned knowledge"}`,
    "",
    "_Maintained by tacitly from reviewed work sessions. Edit the cards, not this block._",
    "",
  ];
  let budget = options.maxChars - header.join("\n").length - END.length - 2;
  const out = [...header];
  for (const section of SECTIONS) {
    const items = eligible
      .filter((c) => c.kind === section.kind)
      .sort((a, b) => value(b, options.usage?.get(b.id)) - value(a, options.usage?.get(a.id)));
    const lines: string[] = [];
    for (const card of items) {
      const line = `- ${bullet(card)}`;
      if (line.length + 1 > budget) continue;
      lines.push(line);
      budget -= line.length + 1;
    }
    if (lines.length) {
      const title = `### ${section.title}`;
      if (title.length + 2 > budget) break;
      out.push(title, ...lines, "");
      budget -= title.length + 2;
    }
  }
  out.push(END);
  return out.join("\n");
}

/** Replace (or append) the managed block. Returns whether the file changed. */
export async function writeAgentsMd(file: string, block: string): Promise<boolean> {
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const start = current.indexOf(BEGIN);
  const end = current.indexOf(END);
  let next: string;
  if (start >= 0 && end > start) {
    next = current.slice(0, start) + block + current.slice(end + END.length);
  } else {
    const sep =
      current.length === 0
        ? ""
        : current.endsWith("\n\n")
          ? ""
          : current.endsWith("\n")
            ? "\n"
            : "\n\n";
    next = `${current}${sep}${block}\n`;
  }
  if (next === current) return false;
  await writeFile(file, next, "utf8");
  return true;
}
