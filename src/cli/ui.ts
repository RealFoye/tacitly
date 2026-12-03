import { machineEvidence } from "../core/lifecycle.js";
import type { Card, Status, Trust } from "../core/types.js";

const useColor = () => Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const wrap = (open: number, close: number) => (text: string) =>
  useColor() ? `\u001b[${open}m${text}\u001b[${close}m` : text;

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
};

export function out(line = ""): void {
  process.stdout.write(`${line}\n`);
}

export function err(line = ""): void {
  process.stderr.write(`${line}\n`);
}

const STATUS_MARK: Record<Status, string> = {
  active: "●",
  stale: "◐",
  candidate: "○",
  retired: "×",
};

export function trustLabel(trust: Trust): string {
  switch (trust) {
    case "reviewed":
      return c.green(trust);
    case "confirmed":
      return c.cyan(trust);
    case "validated":
      return c.blue(trust);
    case "observed":
      return c.yellow(trust);
    default:
      return c.red(trust);
  }
}

export function statusMark(status: Status): string {
  const mark = STATUS_MARK[status];
  if (status === "active") return c.green(mark);
  if (status === "stale") return c.yellow(mark);
  if (status === "retired") return c.dim(mark);
  return mark;
}

function confirmerCount(card: Card): number {
  return new Set(card.confirmations.filter((x) => x.version === card.version).map((x) => x.by))
    .size;
}

export function cardLine(card: Card): string {
  const meta = [
    card.kind,
    card.project,
    card.observations > 1 ? `${card.observations} sessions` : "",
    confirmerCount(card) > 1 ? `confirmed by ${confirmerCount(card)} people` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `${statusMark(card.status)} ${c.bold(card.title)}  ${c.dim(`[${card.id}]`)}\n    ${trustLabel(card.trust)} ${c.dim(meta)}`;
}

export function cardDetail(card: Card): string {
  const machine = machineEvidence(card);
  const lines = [
    `${c.bold(card.title)}  ${c.dim(card.id)}`,
    `${statusMark(card.status)} ${card.status} · ${trustLabel(card.trust)} · ${card.kind} · v${card.version} · ${card.scope}${card.project ? ` · ${card.project}` : ""}`,
  ];
  if (card.summary) lines.push("", card.summary);
  if (card.when) lines.push("", `${c.dim("When:")} ${card.when}`);
  lines.push("", card.body);
  const confirmers = [
    ...new Set(card.confirmations.filter((x) => x.version === card.version).map((x) => x.by)),
  ];
  lines.push(
    "",
    c.dim(
      `Seen in ${card.observations} session(s)` +
        (machine.days > 1 ? ` on ${machine.days} days` : "") +
        (machine.successes || machine.failures
          ? ` · worked ${machine.successes}, failed ${machine.failures}`
          : "") +
        (confirmers.length ? ` · confirmed by ${confirmers.join(", ")}` : "") +
        (card.reviewBy ? ` · re-verify by ${card.reviewBy}` : ""),
    ),
  );
  if (card.evidence.length) {
    lines.push(c.dim("Evidence:"));
    for (const e of card.evidence.slice(-3)) {
      lines.push(c.dim(`  - ${e.signal} · ${e.source}${e.quote ? ` · "${e.quote}"` : ""}`));
    }
  }
  return lines.join("\n");
}

/** Parse "30d", "12h", "2w", "all" or an ISO date into a lower bound. */
export function parseSince(value: string | undefined, now = new Date()): Date | undefined {
  if (!value || value === "all") return undefined;
  const m = /^(\d+)\s*([hdw])$/i.exec(value.trim());
  if (m) {
    const n = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    const ms = unit === "h" ? 3_600_000 : unit === "d" ? 86_400_000 : 7 * 86_400_000;
    return new Date(now.getTime() - n * ms);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new UsageError(`Cannot parse --since "${value}". Use 7d, 12h, 2w, all, or a date.`);
  }
  return date;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
