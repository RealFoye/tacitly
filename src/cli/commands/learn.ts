import { parseArgs } from "node:util";
import { learn } from "../../distill/learn.js";
import { makeProvider, makeSources, openKb } from "../context.js";
import { c, err, out, parseSince } from "../ui.js";

export const LEARN_HELP = `Usage: tacitly learn [options]

Read recent agent sessions and turn them into candidate cards.

Options:
  --source <name>      claude-code, codex or jsonl (repeatable; default: enabled in tacitly.json)
  --path <file|dir>    episode files for --source jsonl (repeatable)
  --since <when>       only sessions modified since (7d, 12h, 2w, all, or a date; default 30d)
  --project <name>     only sessions from this project (directory name or path)
  --limit <n>          process at most n sessions this run (default 25)
  --no-llm             rules only: learn explicit "remember ..." statements, no model calls
  --provider <name>    anthropic, command, replay or none (default from tacitly.json)
  --model <id>         model for the anthropic provider
  --effort <level>     low, medium, high, xhigh or max
  --command <cmd>      for --provider command: a CLI that reads the prompt on stdin
  --replay <file>      for --provider replay: recorded extractions
  --include-active     also read sessions modified in the last idleMinutes
  --reprocess          ignore what was already processed
  --auto               run like a background job: only if 24h passed and 5 new sessions
                       wait (tacitly.json "auto"); safe to call from a hook after every session
  --quiet              print nothing unless something was learned or went wrong
  --dry-run            show what would be learned without writing anything
  --json               machine-readable report
  --kb <dir>           knowledge base (default ~/.tacitly/kb)`;

export async function learnCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: "string", multiple: true },
      path: { type: "string", multiple: true },
      since: { type: "string", default: "30d" },
      project: { type: "string" },
      limit: { type: "string", default: "25" },
      "no-llm": { type: "boolean", default: false },
      provider: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      command: { type: "string" },
      replay: { type: "string" },
      "include-active": { type: "boolean", default: false },
      reprocess: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      auto: { type: "boolean", default: false },
      quiet: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      kb: { type: "string", multiple: true },
    },
  });
  const kb = await openKb(values.kb);
  const provider = makeProvider(kb, {
    llm: !values["no-llm"],
    provider: values.provider,
    model: values.model,
    effort: values.effort,
    command: values.command,
    replay: values.replay,
  });
  const sources = makeSources(kb, values.source, values.path);
  const limit = Number(values.limit);
  const quiet = values.quiet || values.json;
  if (!quiet) {
    err(
      c.dim(
        `Learning into ${kb.name} from ${sources.map((s) => s.name).join(", ")}` +
          `${provider ? ` with ${provider.name}` : " (rules only)"}${values["dry-run"] ? " — dry run" : ""}`,
      ),
    );
  }
  const report = await learn(kb, {
    sources,
    provider,
    since: parseSince(values.since),
    project: values.project,
    limit: Number.isFinite(limit) && limit > 0 ? limit : 25,
    dryRun: values["dry-run"],
    includeActive: values["include-active"],
    reprocess: values.reprocess,
    ...(values.auto
      ? {
          auto: {
            minHours: kb.config.auto.minHours ?? 24,
            minSessions: kb.config.auto.minSessions ?? 5,
          },
        }
      : {}),
    onSession: quiet
      ? undefined
      : ({ episode, created, merged }) => {
          const what = [created ? `${created} new` : "", merged ? `${merged} seen again` : ""]
            .filter(Boolean)
            .join(", ");
          err(
            c.dim(
              `  ${episode.source} ${episode.project ?? ""} ${episode.id.slice(0, 8)}  ${what || "nothing"}`,
            ),
          );
        },
  });

  if (values.json) {
    out(JSON.stringify(report, null, 2));
    return report.errors.length && !report.sessionsProcessed ? 1 : 0;
  }
  if (report.skippedRun) {
    if (!values.quiet) out(c.dim(`Nothing to do: ${report.skippedRun}.`));
    return 0;
  }
  const m = report.maintenance;
  const learnedSomething =
    report.created.length || report.merged.length || m?.validated.length || m?.demoted.length;
  if (values.quiet && !learnedSomething && !report.errors.length) return 0;
  out();
  out(
    `${c.bold(String(report.sessionsProcessed))} session(s) processed` +
      c.dim(
        ` · ${report.skippedUnchanged} unchanged · ${report.skippedActive} still active · ${report.skippedTrivial} trivial`,
      ),
  );
  out(
    `${c.green(String(report.created.length))} new candidate(s) · ${report.merged.length} seen again · ` +
      `${report.confirmed.length} newly confirmed · ${report.suppressed} matched rejected ideas`,
  );
  if (report.dropped.length) {
    out(
      c.dim(
        `${report.dropped.length} extracted item(s) dropped (no verifiable evidence or empty).`,
      ),
    );
  }
  if (report.redactions) out(c.dim(`${report.redactions} sensitive value(s) redacted.`));
  if (m && (m.validated.length || m.demoted.length || m.expired.length)) {
    out(
      `${c.blue(String(m.validated.length))} auto-validated (kept recurring and kept working) · ` +
        `${m.demoted.length} taken back (kept failing) · ${m.expired.length} one-off candidate(s) expired`,
    );
  }
  if (report.pending) {
    out(c.yellow(`${report.pending} more session(s) pending; run again or raise --limit.`));
  }
  for (const e of report.errors.slice(0, 5)) out(c.red(`  ! ${e.session}: ${e.message}`));
  if (report.errors.length > 5) out(c.red(`  ! ...and ${report.errors.length - 5} more errors`));
  if (report.created.length && !values["dry-run"]) {
    out();
    out(`Next: ${c.bold("tacitly review")} to accept or reject the new candidates.`);
  }
  return report.errors.length && !report.sessionsProcessed ? 1 : 0;
}
