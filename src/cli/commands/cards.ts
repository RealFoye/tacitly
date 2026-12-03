import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { parseCard, serializeCard } from "../../core/card.js";
import type { KnowledgeBase } from "../../core/kb.js";
import { changeContent, confirm, review } from "../../core/lifecycle.js";
import { search } from "../../core/search.js";
import {
  type Card,
  isKind,
  KINDS,
  type Kind,
  STATUSES,
  type Status,
  trustRank,
} from "../../core/types.js";
import { openKb, openKbs } from "../context.js";
import { c, cardDetail, cardLine, out, UsageError } from "../ui.js";

function kindsFrom(values: string[] | undefined): Kind[] | undefined {
  if (!values?.length) return undefined;
  for (const v of values)
    if (!isKind(v)) throw new UsageError(`--kind must be one of ${KINDS.join(", ")}`);
  return values as Kind[];
}

export async function listCommand(argv: string[], forceStatus?: Status): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      kind: { type: "string", multiple: true },
      status: { type: "string", multiple: true },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      kb: { type: "string", multiple: true },
    },
  });
  const kb = await openKb(values.kb);
  const { cards, errors } = await kb.load();
  const kinds = kindsFrom(values.kind);
  for (const s of values.status ?? []) {
    if (!(STATUSES as readonly string[]).includes(s)) {
      throw new UsageError(`--status must be one of ${STATUSES.join(", ")}`);
    }
  }
  const statuses: Status[] = forceStatus
    ? [forceStatus]
    : values.status?.length
      ? (values.status as Status[])
      : values.all
        ? [...STATUSES]
        : ["active", "stale", "candidate"];
  const shown = cards
    .filter((card) => statuses.includes(card.status) && (!kinds || kinds.includes(card.kind)))
    .sort((a, b) => b.updated.localeCompare(a.updated));
  if (values.json) {
    out(JSON.stringify(shown, null, 2));
    return 0;
  }
  if (!shown.length) {
    out(c.dim(forceStatus === "candidate" ? "Inbox is empty." : "No cards."));
  }
  for (const card of shown) out(cardLine(card));
  for (const e of errors) out(c.red(`! ${e.message}`));
  if (forceStatus === "candidate" && shown.length) {
    out();
    out(`Review them with ${c.bold("tacitly review")}.`);
  }
  return 0;
}

export async function showCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false }, kb: { type: "string", multiple: true } },
  });
  if (!positionals[0]) throw new UsageError("Usage: tacitly show <id>");
  const kb = await openKb(values.kb);
  const card = await kb.resolve(positionals[0]);
  if (values.json) out(JSON.stringify(card, null, 2));
  else out(cardDetail(card));
  return 0;
}

export async function searchCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      kind: { type: "string", multiple: true },
      limit: { type: "string", default: "5" },
      project: { type: "string" },
      candidates: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      kb: { type: "string", multiple: true },
    },
  });
  const query = positionals.join(" ").trim();
  if (!query) throw new UsageError("Usage: tacitly search <query>");
  const kbs = await openKbs(values.kb);
  const cards: Card[] = [];
  for (const kb of kbs) cards.push(...(await kb.cards()));
  const usage = new Map(
    (await Promise.all(kbs.map((kb) => kb.ledger.usage()))).flatMap((m) => [...m]),
  );
  const hits = search(cards, query, {
    limit: Number(values.limit) || 5,
    kinds: kindsFrom(values.kind),
    project: values.project,
    includeCandidates: values.candidates,
    usage,
  });
  if (values.json) {
    out(
      JSON.stringify(
        hits.map((h) => ({ ...h, card: { ...h.card } })),
        null,
        2,
      ),
    );
    return 0;
  }
  if (!hits.length) out(c.dim("No matches."));
  for (const h of hits) {
    out(`${cardLine(h.card)}  ${c.dim(`score ${h.score}`)}`);
    out(`    ${h.card.summary}`);
  }
  return 0;
}

async function applyToIds(
  argv: string[],
  usage: string,
  fn: (kb: KnowledgeBase, card: Card, now: Date) => Promise<Card>,
  verb: string,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { kb: { type: "string", multiple: true } },
  });
  if (!positionals.length) throw new UsageError(usage);
  const kb = await openKb(values.kb);
  const now = new Date();
  for (const id of positionals) {
    const card = await kb.resolve(id);
    const next = await fn(kb, card, now);
    await kb.save(next);
    out(`${verb} ${c.bold(next.id)} → ${next.status}, ${next.trust}`);
  }
  return 0;
}

export function acceptCommand(argv: string[]): Promise<number> {
  return applyToIds(
    argv,
    "Usage: tacitly accept <id...>",
    async (kb, card, now) => {
      const next = review(card, "accept", kb.user, kb.policy, now);
      await kb.ledger.append({
        t: "review",
        at: now.toISOString(),
        id: card.id,
        action: "accept",
        by: kb.user,
      });
      return next;
    },
    "Accepted",
  );
}

export function rejectCommand(argv: string[]): Promise<number> {
  return applyToIds(
    argv,
    "Usage: tacitly reject <id...>",
    async (kb, card, now) => {
      const next = review(card, "reject", kb.user, kb.policy, now);
      await kb.ledger.append({
        t: "review",
        at: now.toISOString(),
        id: card.id,
        action: "reject",
        by: kb.user,
      });
      return next;
    },
    "Rejected",
  );
}

export function confirmCommand(argv: string[]): Promise<number> {
  return applyToIds(
    argv,
    "Usage: tacitly confirm <id...>",
    async (kb, card, now) => {
      const next = confirm(
        card,
        { by: kb.user, at: now.toISOString(), via: "cli" },
        kb.policy,
        now,
      );
      await kb.ledger.append({
        t: "review",
        at: now.toISOString(),
        id: card.id,
        action: "confirm",
        by: kb.user,
      });
      return next;
    },
    "Confirmed",
  );
}

/** Open the card in $EDITOR; returns the edited card or undefined when unchanged. */
async function editInEditor(card: Card): Promise<Card | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "tacitly-"));
  const file = join(dir, `${card.id}.md`);
  try {
    await writeFile(file, serializeCard(card), "utf8");
    const editor =
      process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
    // EDITOR may include arguments (e.g. "code -w"), so run it through the shell.
    const result = spawnSync(`${editor} "${file}"`, { stdio: "inherit", shell: true });
    if (result.status !== 0) throw new UsageError(`Editor exited with status ${result.status}`);
    const edited = parseCard(await readFile(file, "utf8"), file);
    return edited;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

async function editCard(
  kb: KnowledgeBase,
  card: Card,
  reviewed: boolean | undefined,
): Promise<Card> {
  const edited = await editInEditor(card);
  if (!edited) return card;
  const now = new Date();
  let asReviewed = reviewed;
  if (asReviewed === undefined && process.stdin.isTTY) {
    asReviewed = (await ask("Mark the edited text as reviewed? [Y/n] ")) !== "n";
  }
  const next = changeContent(
    card,
    { title: edited.title, summary: edited.summary, when: edited.when, body: edited.body },
    kb.policy,
    now,
    asReviewed ? { reviewedBy: kb.user } : {},
  );
  const tagsChanged = edited.tags.join(",") !== card.tags.join(",");
  const result = tagsChanged ? { ...next, tags: edited.tags } : next;
  if (result !== card) {
    await kb.ledger.append({
      t: "review",
      at: now.toISOString(),
      id: card.id,
      action: "edit",
      by: kb.user,
    });
  }
  return result;
}

export async function editCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      reviewed: { type: "boolean" },
      kb: { type: "string", multiple: true },
    },
  });
  if (!positionals[0]) throw new UsageError("Usage: tacitly edit <id> [--reviewed]");
  const kb = await openKb(values.kb);
  const card = await kb.resolve(positionals[0]);
  const next = await editCard(kb, card, values.reviewed);
  if (next === card) {
    out(c.dim("No changes."));
    return 0;
  }
  await kb.save(next);
  out(`Saved ${c.bold(next.id)} v${next.version} → ${next.status}, ${next.trust}`);
  return 0;
}

export async function reviewCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { kb: { type: "string", multiple: true } },
  });
  const kb = await openKb(values.kb);
  const all = await kb.cards();
  const queue = positionals.length
    ? await Promise.all(positionals.map((id) => kb.resolve(id)))
    : all
        .filter((card) => card.status === "candidate" || card.status === "stale")
        .sort(
          // Machine-validated first: they have the most evidence behind them.
          (a, b) =>
            trustRank(b.trust) - trustRank(a.trust) ||
            b.observations - a.observations ||
            a.created.localeCompare(b.created),
        );
  if (!queue.length) {
    out(c.dim("Nothing to review."));
    return 0;
  }
  if (!process.stdin.isTTY) {
    throw new UsageError(
      "Interactive review needs a terminal. Use `tacitly accept|reject <id>` in scripts.",
    );
  }
  out(c.dim(`${queue.length} card(s) to review. a=accept r=reject e=edit c=confirm s=skip q=quit`));
  let index = 0;
  for (const original of queue) {
    index++;
    let card = original;
    out();
    out(c.dim(`── ${index}/${queue.length} ──────────────────────────────────`));
    out(cardDetail(card));
    out();
    for (;;) {
      const answer = await ask(`${c.bold("[a]ccept [r]eject [e]dit [c]onfirm [s]kip [q]uit")} › `);
      const now = new Date();
      if (answer === "q") return 0;
      if (answer === "s" || answer === "") break;
      if (answer === "a" || answer === "r") {
        card = review(card, answer === "a" ? "accept" : "reject", kb.user, kb.policy, now);
        await kb.save(card);
        await kb.ledger.append({
          t: "review",
          at: now.toISOString(),
          id: card.id,
          action: answer === "a" ? "accept" : "reject",
          by: kb.user,
        });
        out(answer === "a" ? c.green("Accepted.") : c.red("Rejected."));
        break;
      }
      if (answer === "c") {
        card = confirm(card, { by: kb.user, at: now.toISOString(), via: "cli" }, kb.policy, now);
        await kb.save(card);
        await kb.ledger.append({
          t: "review",
          at: now.toISOString(),
          id: card.id,
          action: "confirm",
          by: kb.user,
        });
        out(c.cyan(`Confirmed → ${card.status}, ${card.trust}.`));
        break;
      }
      if (answer === "e") {
        const next = await editCard(kb, card, undefined);
        if (next !== card) {
          card = next;
          await kb.save(card);
          out(c.cyan(`Saved v${card.version} → ${card.status}, ${card.trust}.`));
          break;
        }
        out(c.dim("No changes."));
      }
    }
  }
  return 0;
}
