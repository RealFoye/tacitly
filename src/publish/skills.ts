/**
 * Compile procedure cards into Agent Skills (SKILL.md folders) that Claude
 * Code, Codex, Cursor, Gemini CLI and other compatible tools can load.
 *
 * Generated skills carry `metadata.generated-by: tacitly`. Only folders with
 * that marker are ever overwritten or removed, so hand-written skills in the
 * same directory are safe.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { clip, hasCjk, normalize, slugify } from "../core/text.js";
import { atLeast, type Card, type Trust } from "../core/types.js";

export const GENERATED_MARKER = "generated-by: tacitly";

export interface ExportSkillsOptions {
  outDir: string;
  minTrust: Trust;
  project?: string | undefined;
  dryRun?: boolean;
}

export interface ExportSkillsReport {
  written: string[];
  removed: string[];
  skippedHandWritten: string[];
}

export function skillName(card: Card): string {
  const base = card.id.startsWith(`${card.kind}-`) ? card.id.slice(card.kind.length + 1) : card.id;
  const name = slugify(base, 64) || `skill-${card.id.slice(-8)}`;
  return name.slice(0, 64).replace(/-+$/g, "");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function skillDescription(card: Card): string {
  const parts = [oneLine(card.summary || card.title)];
  if (card.when) {
    const when = oneLine(card.when).replace(/^when\s+/i, "");
    parts.push(hasCjk(when) ? `适用场景：${when}` : `Use when ${when}.`);
  }
  return clip(parts.join(" "), 1024);
}

/** "**Title** — summary", or just the title when the summary repeats it. */
export function bullet(card: Card): string {
  return normalize(card.summary) && normalize(card.summary) !== normalize(card.title)
    ? `**${card.title}** — ${card.summary}`
    : card.title;
}

function relatedPitfalls(card: Card, cards: Card[]): Card[] {
  return cards.filter(
    (c) =>
      c.kind === "pitfall" &&
      (c.status === "active" || c.status === "stale") &&
      (card.links.includes(c.id) ||
        c.links.includes(card.id) ||
        (c.tags.some((t) => card.tags.includes(t)) &&
          (!card.project || !c.project || c.project === card.project))),
  );
}

export function renderSkill(card: Card, cards: Card[]): string {
  const frontmatter = {
    name: skillName(card),
    description: skillDescription(card),
    metadata: {
      "generated-by": "tacitly",
      "tacitly-id": card.id,
      "tacitly-version": String(card.version),
      "tacitly-trust": card.trust,
    },
  };
  const lines = [`---`, stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd(), `---`, ``];
  lines.push(`# ${card.title}`, ``);
  if (card.when) lines.push(`**When:** ${card.when}`, ``);
  lines.push(card.body.trim(), ``);
  const pitfalls = relatedPitfalls(card, cards);
  if (pitfalls.length) {
    lines.push(`## Known pitfalls`, ``);
    for (const p of pitfalls) lines.push(`- ${bullet(p)}`);
    lines.push(``);
  }
  const confirmers = new Set(card.confirmations.map((c) => c.by)).size;
  lines.push(
    `---`,
    ``,
    `_Learned from ${card.observations} session${card.observations === 1 ? "" : "s"}; trust: ${card.trust}` +
      `${confirmers ? `, confirmed by ${confirmers} ${confirmers === 1 ? "person" : "people"}` : ""}` +
      `${card.reviewBy ? `; re-verify by ${card.reviewBy}` : ""}. ` +
      (card.trust === "validated"
        ? "Validated automatically because it kept recurring in sessions that worked; no person has reviewed it yet, so check the result. "
        : "") +
      `If this skill is wrong or outdated, say so, so it can be fixed._`,
    ``,
  );
  return lines.join("\n");
}

async function isGenerated(dir: string): Promise<boolean> {
  try {
    return (await readFile(join(dir, "SKILL.md"), "utf8")).includes(GENERATED_MARKER);
  } catch {
    return false;
  }
}

export function exportableProcedures(cards: Card[], options: ExportSkillsOptions): Card[] {
  return cards.filter(
    (c) =>
      c.kind === "procedure" &&
      c.status === "active" &&
      atLeast(c.trust, options.minTrust) &&
      (!options.project || !c.project || c.project === options.project),
  );
}

export async function exportSkills(
  cards: Card[],
  options: ExportSkillsOptions,
): Promise<ExportSkillsReport> {
  const report: ExportSkillsReport = { written: [], removed: [], skippedHandWritten: [] };
  const procedures = exportableProcedures(cards, options);
  const wanted = new Map<string, Card>();
  for (const card of procedures) {
    let name = skillName(card);
    for (let n = 2; wanted.has(name); n++) name = `${skillName(card).slice(0, 60)}-${n}`;
    wanted.set(name, card);
  }
  if (!options.dryRun) await mkdir(options.outDir, { recursive: true });

  for (const [name, card] of wanted) {
    const dir = join(options.outDir, name);
    if (existsSync(join(dir, "SKILL.md")) && !(await isGenerated(dir))) {
      report.skippedHandWritten.push(name);
      continue;
    }
    if (!options.dryRun) {
      await mkdir(dir, { recursive: true });
      const content = renderSkill(card, cards).replace(/^name: .*$/m, `name: ${name}`);
      await writeFile(join(dir, "SKILL.md"), content, "utf8");
    }
    report.written.push(name);
  }

  // Remove generated skills whose card no longer qualifies.
  let existing: string[] = [];
  try {
    existing = (await readdir(options.outDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    existing = [];
  }
  for (const name of existing) {
    if (wanted.has(name)) continue;
    const dir = join(options.outDir, name);
    if (await isGenerated(dir)) {
      if (!options.dryRun) await rm(dir, { recursive: true, force: true });
      report.removed.push(name);
    }
  }
  return report;
}
