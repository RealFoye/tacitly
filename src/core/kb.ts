/**
 * A knowledge base is a directory (ideally a git repository):
 *
 *   tacitly.json        configuration
 *   inbox/<id>.md       candidates waiting for evidence or review
 *   cards/<id>.md       active, stale and retired cards
 *   rejected/<id>.md    rejected cards (kept so the same idea is not re-learned)
 *   .tacitly/           local state, ignored by git: ledger and ingest cursors
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { CardFormatError, makeCardId, parseCard, serializeCard } from "./card.js";
import { Ledger } from "./ledger.js";
import { DEFAULT_PERSONAL_POLICY, DEFAULT_TEAM_POLICY } from "./lifecycle.js";
import { createRedactor, type Redactor } from "./redact.js";
import { type Card, type Kind, type Policy, SCOPES, type Scope, TRUST_LEVELS } from "./types.js";

export const CONFIG_FILE = "tacitly.json";
export const DEFAULT_MODEL = "claude-opus-5-5";

const PolicySchema = z.object({
  activateAt: z.enum(TRUST_LEVELS),
  reviewEveryDays: z.number().int().nonnegative(),
  minConfirmationsToPromote: z.number().int().positive(),
  staleAfterWrong: z.number().int().positive(),
  maxEvidence: z.number().int().positive(),
  autoValidate: z
    .object({
      enabled: z.boolean(),
      minSessions: z.number().int().positive(),
      minDays: z.number().int().positive(),
      minSuccesses: z.number().int().nonnegative(),
      minSuccessfulUses: z.number().int().positive(),
    })
    .partial(),
  candidateTtlDays: z.number().int().nonnegative(),
});

const ConfigSchema = z.object({
  name: z.string().default("knowledge"),
  scope: z.enum(SCOPES).default("personal"),
  user: z.string().optional(),
  policy: PolicySchema.partial().default({}),
  redaction: z
    .object({
      emails: z.boolean().optional(),
      phones: z.boolean().optional(),
      ipAddresses: z.boolean().optional(),
      homePaths: z.boolean().optional(),
      extraPatterns: z
        .array(
          z.object({
            name: z.string(),
            pattern: z.string(),
            flags: z.string().optional(),
            replacement: z.string().optional(),
          }),
        )
        .optional(),
    })
    .default({}),
  distill: z
    .object({
      provider: z.enum(["anthropic", "command", "replay", "none"]).default("anthropic"),
      model: z.string().default(DEFAULT_MODEL),
      effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
      command: z.string().optional(),
      replayFile: z.string().optional(),
      maxItemsPerSession: z.number().int().positive().default(5),
      maxTranscriptChars: z.number().int().positive().default(60_000),
    })
    .default({
      provider: "anthropic",
      model: DEFAULT_MODEL,
      effort: "medium",
      maxItemsPerSession: 5,
      maxTranscriptChars: 60_000,
    }),
  sources: z
    .object({
      "claude-code": z.object({ enabled: z.boolean(), dir: z.string() }).partial().optional(),
      codex: z.object({ enabled: z.boolean(), dir: z.string() }).partial().optional(),
      jsonl: z
        .object({ paths: z.array(z.string()) })
        .partial()
        .optional(),
    })
    .default({}),
  /** Sessions modified more recently than this are treated as still running. */
  idleMinutes: z.number().nonnegative().default(30),
  /** Gate for `learn --auto`: run at most every `minHours`, once `minSessions` new sessions wait. */
  auto: z
    .object({ minHours: z.number().nonnegative(), minSessions: z.number().int().positive() })
    .partial()
    .default({}),
});

export type KbConfig = z.infer<typeof ConfigSchema>;

export class KbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KbError";
  }
}

export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

/** Default location of the personal knowledge base. */
export function defaultKbDir(): string {
  if (process.env.TACITLY_KB) return resolve(expandHome(process.env.TACITLY_KB));
  const home = process.env.TACITLY_HOME
    ? expandHome(process.env.TACITLY_HOME)
    : join(homedir(), ".tacitly");
  return join(home, "kb");
}

const DIRS = { candidate: "inbox", card: "cards", rejected: "rejected" } as const;

export interface LoadResult {
  cards: Card[];
  errors: CardFormatError[];
}

export class KnowledgeBase {
  readonly ledger: Ledger;
  readonly policy: Policy;
  readonly redactor: Redactor;
  /** Redactor used before knowledge leaves a personal knowledge base. */
  readonly strictRedactor: Redactor;

  private constructor(
    readonly dir: string,
    readonly config: KbConfig,
  ) {
    const defaults = config.scope === "personal" ? DEFAULT_PERSONAL_POLICY : DEFAULT_TEAM_POLICY;
    this.policy = {
      ...defaults,
      ...config.policy,
      autoValidate: { ...defaults.autoValidate, ...config.policy.autoValidate },
    };
    this.ledger = new Ledger(join(dir, ".tacitly", "events.jsonl"));
    this.redactor = createRedactor(config.redaction);
    this.strictRedactor = createRedactor({
      ...config.redaction,
      emails: true,
      phones: true,
      ipAddresses: true,
      homePaths: true,
    });
  }

  get name(): string {
    return this.config.name;
  }

  get scope(): Scope {
    return this.config.scope;
  }

  static async open(dir: string): Promise<KnowledgeBase> {
    const root = resolve(expandHome(dir));
    const file = join(root, CONFIG_FILE);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new KbError(
          `No knowledge base at ${root}. Run \`tacitly init${dir === defaultKbDir() ? "" : ` ${dir}`}\` first.`,
        );
      }
      throw new KbError(`Cannot read ${file}: ${(err as Error).message}`);
    }
    const parsed = ConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new KbError(`Invalid ${file} at "${issue?.path.join(".")}": ${issue?.message}`);
    }
    return new KnowledgeBase(root, parsed.data);
  }

  static exists(dir: string): boolean {
    return existsSync(join(resolve(expandHome(dir)), CONFIG_FILE));
  }

  static async init(
    dir: string,
    options: { scope?: Scope; name?: string } = {},
  ): Promise<KnowledgeBase> {
    const root = resolve(expandHome(dir));
    if (KnowledgeBase.exists(root)) throw new KbError(`A knowledge base already exists at ${root}`);
    const scope = options.scope ?? "personal";
    await mkdir(root, { recursive: true });
    for (const sub of Object.values(DIRS)) {
      await mkdir(join(root, sub), { recursive: true });
      await writeFile(join(root, sub, ".gitkeep"), "", "utf8");
    }
    const policy = scope === "personal" ? DEFAULT_PERSONAL_POLICY : DEFAULT_TEAM_POLICY;
    const config = {
      name: options.name ?? (scope === "personal" ? "personal" : basename(root)),
      scope,
      policy,
      redaction: { emails: true, phones: true, ipAddresses: false, homePaths: true },
      distill: {
        provider: "anthropic",
        model: DEFAULT_MODEL,
        effort: "medium",
        maxItemsPerSession: 5,
        maxTranscriptChars: 60_000,
      },
      sources:
        scope === "personal"
          ? {
              "claude-code": { enabled: true, dir: "~/.claude/projects" },
              codex: { enabled: true, dir: "~/.codex/sessions" },
            }
          : { jsonl: { paths: [] } },
      idleMinutes: 30,
      auto: { minHours: 24, minSessions: 5 },
    };
    await writeFile(join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, "utf8");
    await writeFile(join(root, ".gitignore"), ".tacitly/\n", "utf8");
    await writeFile(join(root, "README.md"), kbReadme(config.name, scope), "utf8");
    return KnowledgeBase.open(root);
  }

  /** Who is acting. Used for confirmations and reviews. */
  get user(): string {
    if (process.env.TACITLY_USER) return process.env.TACITLY_USER;
    if (this.config.user) return this.config.user;
    try {
      const name = execFileSync("git", ["config", "user.name"], {
        cwd: this.dir,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
      if (name) return name;
    } catch {
      // git not installed or no identity configured
    }
    try {
      return userInfo().username || "me";
    } catch {
      return "me";
    }
  }

  private pathFor(card: Card): string {
    const dir =
      card.trust === "rejected"
        ? DIRS.rejected
        : card.status === "candidate"
          ? DIRS.candidate
          : DIRS.card;
    return join(this.dir, dir, `${card.id}.md`);
  }

  async load(): Promise<LoadResult> {
    const cards: Card[] = [];
    const errors: CardFormatError[] = [];
    const seen = new Set<string>();
    for (const sub of [DIRS.card, DIRS.candidate, DIRS.rejected]) {
      const dir = join(this.dir, sub);
      let files: string[] = [];
      try {
        files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      for (const file of files) {
        const path = join(dir, file);
        try {
          const card = parseCard(await readFile(path, "utf8"), join(sub, file));
          if (seen.has(card.id)) {
            errors.push(new CardFormatError(`duplicate id "${card.id}"`, join(sub, file)));
            continue;
          }
          seen.add(card.id);
          cards.push(card);
        } catch (err) {
          if (err instanceof CardFormatError) errors.push(err);
          else throw err;
        }
      }
    }
    return { cards, errors };
  }

  async cards(): Promise<Card[]> {
    return (await this.load()).cards;
  }

  async get(id: string): Promise<Card | undefined> {
    return (await this.cards()).find((c) => c.id === id);
  }

  /** Resolve a full id or an unambiguous prefix. */
  async resolve(idOrPrefix: string): Promise<Card> {
    const cards = await this.cards();
    const exact = cards.find((c) => c.id === idOrPrefix);
    if (exact) return exact;
    const matches = cards.filter((c) => c.id.startsWith(idOrPrefix));
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) throw new KbError(`No card "${idOrPrefix}" in ${this.name}`);
    throw new KbError(
      `"${idOrPrefix}" is ambiguous: ${matches
        .slice(0, 5)
        .map((c) => c.id)
        .join(", ")}${matches.length > 5 ? ", ..." : ""}`,
    );
  }

  async newId(kind: Kind, title: string, tags: string[] = []): Promise<string> {
    const ids = new Set((await this.cards()).map((c) => c.id));
    return makeCardId(kind, title, (id) => ids.has(id), tags);
  }

  /** Write a card to the directory matching its status, moving it if needed. */
  async save(card: Card): Promise<string> {
    const target = this.pathFor(card);
    await mkdir(join(target, ".."), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}`;
    await writeFile(tmp, serializeCard(card), "utf8");
    await rename(tmp, target);
    for (const sub of Object.values(DIRS)) {
      const other = join(this.dir, sub, `${card.id}.md`);
      if (other !== target && existsSync(other)) await rm(other);
    }
    return target;
  }

  /**
   * Take the learning lock so two runs (say, two editor windows firing the
   * same hook) do not process the same sessions. Returns a release function,
   * or undefined when another live run holds the lock. Locks older than an
   * hour are treated as left over from a crash.
   */
  async lock(now = new Date()): Promise<(() => Promise<void>) | undefined> {
    const file = join(this.dir, ".tacitly", "learn.lock");
    await mkdir(join(this.dir, ".tacitly"), { recursive: true });
    const body = JSON.stringify({ pid: process.pid, at: now.toISOString() });
    try {
      await writeFile(file, body, { encoding: "utf8", flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      let at = 0;
      try {
        at = Date.parse((JSON.parse(await readFile(file, "utf8")) as { at: string }).at);
      } catch {
        // unreadable lock: treat as stale
      }
      if (Number.isFinite(at) && now.getTime() - at < 3_600_000) return undefined;
      await writeFile(file, body, "utf8");
    }
    return async () => {
      await rm(file, { force: true });
    };
  }

  stateFile(): string {
    return join(this.dir, ".tacitly", "state.json");
  }

  async readState(): Promise<KbState> {
    try {
      const raw = JSON.parse(await readFile(this.stateFile(), "utf8")) as Partial<KbState>;
      return {
        processed: raw.processed ?? {},
        ...(raw.lastRunAt ? { lastRunAt: raw.lastRunAt } : {}),
      };
    } catch {
      return { processed: {} };
    }
  }

  async writeState(state: KbState): Promise<void> {
    await mkdir(join(this.dir, ".tacitly"), { recursive: true });
    await writeFile(this.stateFile(), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  }
}

export interface KbState {
  /** `<source>:<session id>` → fingerprint of the session file when it was processed. */
  processed: Record<string, string>;
  /** When `learn` last completed (used by `learn --auto`). */
  lastRunAt?: string;
}

function kbReadme(name: string, scope: Scope): string {
  return `# ${name}

A [tacitly](https://github.com/RealFoye/tacitly) knowledge base (${scope}).

- \`cards/\` knowledge that agents can use (status: active, stale or retired)
- \`inbox/\` candidates waiting for confirmation or review
- \`rejected/\` ideas a person rejected, kept so they are not learned again

Every card is a Markdown file. Review changes like code: read the diff, then merge.
${
  scope === "personal"
    ? ""
    : `
## Review rules

Cards reach agents only after review (\`policy.activateAt: "reviewed"\`).
Use a CODEOWNERS file to decide who may approve changes to \`cards/\`.
`
}`;
}
