import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultKbDir, expandHome, KnowledgeBase } from "../../core/kb.js";
import { maintain } from "../../core/maintain.js";
import { atLeast, KINDS, STATUSES, TRUST_LEVELS } from "../../core/types.js";
import { serveStdio } from "../../mcp/server.js";
import { makeSources, openKb, openKbs } from "../context.js";
import { c, err, out } from "../ui.js";

export async function initCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { team: { type: "boolean", default: false }, name: { type: "string" } },
  });
  const dir = positionals[0] ? resolve(expandHome(positionals[0])) : defaultKbDir();
  const kb = await KnowledgeBase.init(dir, {
    scope: values.team ? "team" : "personal",
    ...(values.name ? { name: values.name } : {}),
  });
  out(`Created a ${kb.scope} knowledge base at ${c.bold(kb.dir)}`);
  out();
  if (kb.scope === "personal") {
    out("Next:");
    out(
      `  1. ${c.bold("tacitly learn")}            learn from your recent Claude Code / Codex sessions`,
    );
    out(`  2. ${c.bold("tacitly review")}           accept or reject what was learned`);
    out(
      `  3. ${c.bold("claude mcp add --scope user tacitly -- npx -y tacitly serve")}   let agents use it`,
    );
    out();
    out(c.dim("Learning calls a model; set ANTHROPIC_API_KEY, or use --no-llm for rules only."));
  } else {
    out("Next:");
    out("  1. Commit this directory to a git repository your team can open pull requests against.");
    out("  2. Add a CODEOWNERS entry for cards/ so reviews are required.");
    out(`  3. Teammates promote cards with ${c.bold(`tacitly promote <id> --to ${dir}`)}`);
    out(`  4. Serve it to agents: ${c.bold(`tacitly serve --kb ~/.tacitly/kb --kb ${dir}`)}`);
  }
  return 0;
}

export async function maintainCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      kb: { type: "string", multiple: true },
    },
  });
  const kb = await openKb(values.kb);
  const report = await maintain(kb, { dryRun: values["dry-run"] });
  if (values.json) {
    out(JSON.stringify(report, null, 2));
    return 0;
  }
  if (!report.changed.length) out(c.dim("No status changes."));
  for (const ch of report.changed) out(`${ch.id}: ${ch.from} → ${c.bold(ch.to)}`);
  if (report.validated.length) {
    out();
    out(c.blue(`Auto-validated (kept recurring and kept working): ${report.validated.join(", ")}`));
  }
  if (report.demoted.length) {
    out(
      c.yellow(`Taken back (machine-validated, then kept failing): ${report.demoted.join(", ")}`),
    );
  }
  if (report.expired.length) {
    out(c.dim(`Expired one-off candidates: ${report.expired.join(", ")}`));
  }
  if (report.stale.length) {
    out();
    out(c.yellow(`${report.stale.length} stale card(s) need a look:`));
    for (const id of report.stale) out(`  ${id}`);
    out(c.dim("  Confirm them if they still hold, edit them, or reject them (`tacitly review`)."));
  }
  if (report.duplicates.length) {
    out();
    out(c.yellow("Possible duplicates:"));
    for (const d of report.duplicates.slice(0, 20))
      out(`  ${d.a}  ≈  ${d.b}  ${c.dim(`(${d.score})`)}`);
  }
  if (report.promotable.length) {
    out();
    out(c.green("Ready to share with a team (`tacitly promote <id> --to <team kb>`):"));
    for (const id of report.promotable) out(`  ${id}`);
  }
  for (const e of report.formatErrors) out(c.red(`! ${e}`));
  return 0;
}

export async function statsCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { json: { type: "boolean", default: false }, kb: { type: "string", multiple: true } },
  });
  const kb = await openKb(values.kb);
  const cards = await kb.cards();
  const versions = new Map(cards.map((card) => [card.id, card.version]));
  const usage = await kb.ledger.usage(versions);
  const events = await kb.ledger.read();
  const count = <T extends string>(keys: readonly T[], pick: (card: (typeof cards)[number]) => T) =>
    Object.fromEntries(keys.map((k) => [k, cards.filter((card) => pick(card) === k).length]));
  const served = cards.filter((card) => card.status === "active" || card.status === "stale");
  const used = served.filter((card) => (usage.get(card.id)?.retrieved ?? 0) > 0);
  const rows = served
    .map((card) => ({ card, u: usage.get(card.id) }))
    .filter((r) => r.u)
    .sort(
      (a, b) =>
        b.u!.helped - b.u!.wrong - (a.u!.helped - a.u!.wrong) || b.u!.retrieved - a.u!.retrieved,
    );
  const summary = {
    knowledgeBase: kb.name,
    cards: cards.length,
    byStatus: count(STATUSES, (card) => card.status),
    byTrust: count(TRUST_LEVELS, (card) => card.trust),
    byKind: count(KINDS, (card) => card.kind),
    learnedEvents: events.filter((e) => e.t === "learned").length,
    retrievals: events.filter((e) => e.t === "retrieval").length,
    servedCards: served.length,
    servedCardsEverRetrieved: used.length,
    outcomes: {
      helped: rows.reduce((n, r) => n + r.u!.helped, 0),
      wrong: rows.reduce((n, r) => n + r.u!.wrong, 0),
      notApplicable: rows.reduce((n, r) => n + r.u!.notApplicable, 0),
    },
    top: rows.slice(0, 10).map((r) => ({ id: r.card.id, ...r.u })),
    reportedWrong: rows.filter((r) => r.u!.wrong > 0).map((r) => r.card.id),
    neverRetrieved: served.filter((card) => !usage.get(card.id)?.retrieved).map((card) => card.id),
  };
  if (values.json) {
    out(JSON.stringify(summary, null, 2));
    return 0;
  }
  out(`${c.bold(kb.name)} · ${cards.length} card(s)`);
  out(
    c.dim(
      `  status  ${Object.entries(summary.byStatus)
        .map(([k, v]) => `${k} ${v}`)
        .join(" · ")}\n` +
        `  trust   ${Object.entries(summary.byTrust)
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")}`,
    ),
  );
  out();
  out(
    `Learned ${summary.learnedEvents} time(s); agents searched ${summary.retrievals} time(s); ` +
      `${summary.servedCardsEverRetrieved}/${summary.servedCards} usable card(s) were ever retrieved.`,
  );
  out(
    `Reported outcomes: ${c.green(`${summary.outcomes.helped} helped`)} · ${summary.outcomes.notApplicable} not applicable · ${c.red(`${summary.outcomes.wrong} wrong`)}`,
  );
  if (rows.length) {
    out();
    out(c.bold("Most useful"));
    for (const r of rows.slice(0, 5)) {
      out(
        `  ${r.card.id}  ${c.dim(
          `retrieved ${r.u!.retrieved} · helped ${r.u!.helped} · wrong ${r.u!.wrong}` +
            (r.u!.usedInSessions
              ? ` · used in ${r.u!.usedInSessions} session(s), approved after ${r.u!.confirmedAfterUse}`
              : ""),
        )}`,
      );
    }
  }
  if (summary.reportedWrong.length) {
    out();
    out(c.yellow(`Reported wrong at least once: ${summary.reportedWrong.join(", ")}`));
  }
  return 0;
}

export async function serveCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      "read-only": { type: "boolean", default: false },
      kb: { type: "string", multiple: true },
    },
  });
  const kbs = await openKbs(values.kb);
  // stdout belongs to the MCP protocol; diagnostics go to stderr only.
  err(`tacitly: serving ${kbs.map((kb) => kb.name).join(", ")} over MCP (stdio)`);
  await serveStdio(kbs, {
    project: values.project ?? basename(process.cwd()),
    readOnly: values["read-only"],
  });
  return new Promise<number>(() => {
    // keep running until the client closes stdin
  });
}

export async function doctorCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { kb: { type: "string", multiple: true } } });
  let problems = 0;
  const ok = (msg: string) => out(`${c.green("✓")} ${msg}`);
  const bad = (msg: string) => {
    problems++;
    out(`${c.red("✗")} ${msg}`);
  };
  const warn = (msg: string) => out(`${c.yellow("!")} ${msg}`);

  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 22) ok(`Node.js ${process.versions.node}`);
  else bad(`Node.js ${process.versions.node}; tacitly needs 22 or newer`);

  let kbs: KnowledgeBase[] = [];
  try {
    kbs = await openKbs(values.kb);
  } catch (e) {
    bad((e as Error).message);
  }
  for (const kb of kbs) {
    const { cards, errors } = await kb.load();
    ok(`Knowledge base "${kb.name}" (${kb.scope}) at ${kb.dir}: ${cards.length} card(s)`);
    for (const e of errors) bad(e.message);
    const usable = cards.filter(
      (card) => atLeast(card.trust, kb.policy.activateAt) && card.status === "active",
    );
    out(c.dim(`    ${usable.length} active · activation at "${kb.policy.activateAt}"`));
    const distill = kb.config.distill;
    if (distill.provider === "anthropic") {
      if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
        ok(`Learning with ${distill.model} (credentials from environment)`);
      } else {
        warn(
          `Learning with ${distill.model}: no ANTHROPIC_API_KEY in the environment. ` +
            "A profile from `ant auth login` also works; otherwise use --no-llm or the command provider.",
        );
      }
    } else {
      ok(`Learning with provider "${distill.provider}"`);
    }
    try {
      for (const source of makeSources(kb, undefined, undefined)) {
        let n = 0;
        for await (const _ of source.list({})) n++;
        if (n) ok(`Source ${source.name}: ${n} session file(s) found`);
        else warn(`Source ${source.name}: no sessions found`);
      }
    } catch (e) {
      warn((e as Error).message);
    }
    if (kb.scope !== "personal" && !existsSync(resolve(kb.dir, ".git"))) {
      warn(`${kb.dir} is not a git repository; team review relies on pull requests`);
    }
  }
  return problems ? 1 : 0;
}
