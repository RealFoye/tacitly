import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { shortHash, slugify, squash } from "./text.js";
import {
  type Card,
  type Confirmation,
  type Evidence,
  KINDS,
  type Kind,
  PATH_OUTCOMES,
  SCOPES,
  SIGNAL_KINDS,
  STATUSES,
  TRUST_LEVELS,
} from "./types.js";

const EvidenceSchema = z.object({
  source: z.string(),
  session: z.string(),
  at: z.string(),
  signal: z.enum(SIGNAL_KINDS).catch("manual"),
  quote: z.string().optional(),
  outcome: z.enum(PATH_OUTCOMES).optional().catch(undefined),
});

const ConfirmationSchema = z.object({
  by: z.string(),
  at: z.string(),
  version: z.number().int().positive(),
  via: z.enum(["session", "feedback", "review", "cli", "promotion"]).catch("cli"),
});

const FrontmatterSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(KINDS),
  title: z.string().min(1),
  summary: z.string().default(""),
  when: z.string().optional(),
  status: z.enum(STATUSES).default("candidate"),
  trust: z.enum(TRUST_LEVELS).default("observed"),
  scope: z.enum(SCOPES).default("personal"),
  project: z.string().optional(),
  version: z.number().int().positive().default(1),
  fingerprint: z.string().optional(),
  version_at: z.string().optional(),
  created: z.string().optional(),
  updated: z.string().optional(),
  review_by: z.string().optional(),
  observations: z.number().int().nonnegative().default(1),
  confirmations: z.array(ConfirmationSchema).default([]),
  evidence: z.array(EvidenceSchema).default([]),
  tags: z.array(z.string()).default([]),
  links: z.array(z.string()).default([]),
});

export class CardFormatError extends Error {
  constructor(
    message: string,
    readonly file?: string,
  ) {
    super(file ? `${file}: ${message}` : message);
    this.name = "CardFormatError";
  }
}

/** Content hash. Whitespace changes do not change it; wording changes do. */
export function fingerprintOf(card: Pick<Card, "title" | "summary" | "body" | "when">): string {
  const content = [card.title, card.summary, card.when ?? "", card.body].map(squash).join("\n");
  return `sha256:${shortHash(content, 16)}`;
}

/**
 * Readable, stable ids. Titles without Latin letters (e.g. Chinese) fall back
 * to their tags plus a short hash, so ids and skill names stay ASCII.
 */
export function makeCardId(
  kind: Kind,
  title: string,
  taken: (id: string) => boolean,
  tags: string[] = [],
): string {
  const fromTags = slugify(tags.join(" "), 32);
  const slug =
    slugify(title) || (fromTags ? `${fromTags}-${shortHash(title, 6)}` : shortHash(title, 8));
  const base = `${kind}-${slug}`;
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  return `${base}-${shortHash(`${title}${Date.now()}`, 6)}`;
}

function toIso(value: unknown, fallback: string): string {
  if (typeof value === "string" && value) return value;
  if (value instanceof Date) return value.toISOString();
  return fallback;
}

export function parseCard(text: string, file?: string): Card {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new CardFormatError("missing YAML frontmatter", file);
  let raw: unknown;
  try {
    raw = parseYaml(match[1]!, { schema: "core" });
  } catch (err) {
    throw new CardFormatError(`invalid YAML: ${(err as Error).message}`, file);
  }
  if (raw && typeof raw === "object") {
    // YAML may parse ISO timestamps into Date objects depending on schema; normalise.
    for (const key of ["created", "updated", "review_by", "version_at"]) {
      const obj = raw as Record<string, unknown>;
      if (obj[key] instanceof Date) obj[key] = (obj[key] as Date).toISOString();
    }
  }
  const parsed = FrontmatterSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new CardFormatError(
      `invalid frontmatter at "${issue?.path.join(".") ?? "?"}": ${issue?.message ?? "unknown"}`,
      file,
    );
  }
  const fm = parsed.data;
  const body = (match[2] ?? "").replace(/^\s*\n/, "").replace(/\s+$/, "");
  const now = new Date().toISOString();
  const card: Card = {
    id: fm.id,
    kind: fm.kind,
    title: fm.title,
    summary: fm.summary,
    when: fm.when,
    status: fm.status,
    trust: fm.trust,
    scope: fm.scope,
    project: fm.project,
    version: fm.version,
    fingerprint: fm.fingerprint ?? "",
    versionAt: fm.version_at,
    created: toIso(fm.created, now),
    updated: toIso(fm.updated, now),
    reviewBy: fm.review_by,
    observations: fm.observations,
    confirmations: fm.confirmations as Confirmation[],
    evidence: fm.evidence as Evidence[],
    tags: fm.tags,
    links: fm.links,
    body,
  };
  if (!card.fingerprint) card.fingerprint = fingerprintOf(card);
  return card;
}

export function serializeCard(card: Card): string {
  const fm: Record<string, unknown> = {
    id: card.id,
    kind: card.kind,
    title: card.title,
    summary: card.summary,
  };
  if (card.when) fm.when = card.when;
  fm.status = card.status;
  fm.trust = card.trust;
  fm.scope = card.scope;
  if (card.project) fm.project = card.project;
  fm.version = card.version;
  fm.fingerprint = card.fingerprint;
  if (card.versionAt) fm.version_at = card.versionAt;
  fm.created = card.created;
  fm.updated = card.updated;
  if (card.reviewBy) fm.review_by = card.reviewBy;
  fm.observations = card.observations;
  if (card.tags.length) fm.tags = card.tags;
  if (card.links.length) fm.links = card.links;
  if (card.confirmations.length) fm.confirmations = card.confirmations;
  if (card.evidence.length) {
    fm.evidence = card.evidence.map((e) => {
      const out: Record<string, unknown> = {
        source: e.source,
        session: e.session,
        at: e.at,
        signal: e.signal,
      };
      if (e.quote) out.quote = e.quote;
      if (e.outcome) out.outcome = e.outcome;
      return out;
    });
  }
  const yaml = stringifyYaml(fm, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n\n${card.body.trim()}\n`;
}
