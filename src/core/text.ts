import { createHash } from "node:crypto";

const CJK = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]/;
const CJK_RUN = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]+/g;
const WORD = /[\p{L}\p{N}_]+/gu;

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "we",
  "what",
  "when",
  "with",
  "you",
]);

/** Collapse whitespace and trim. */
export function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Lowercase, strip punctuation, collapse whitespace. Used for loose comparisons. */
export function normalize(text: string): string {
  return squash(text.toLowerCase().replace(/[^\p{L}\p{N}_\s]+/gu, " "));
}

/**
 * Tokenize for search and similarity.
 *
 * Latin and digit runs become words (split on camelCase is not attempted).
 * CJK runs become overlapping bigrams, plus the character itself for
 * single-character runs, which works well for Chinese and Japanese without a
 * dictionary.
 */
export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  for (const run of lower.match(CJK_RUN) ?? []) {
    const chars = [...run];
    if (chars.length === 1) tokens.push(run);
    for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i]! + chars[i + 1]!);
  }
  const latin = lower.replace(CJK_RUN, " ");
  for (const word of latin.match(WORD) ?? []) {
    if (word.length < 2 && !/\d/.test(word)) continue;
    if (STOPWORDS.has(word)) continue;
    tokens.push(word);
  }
  return tokens;
}

/** Jaccard similarity of token sets, 0..1. */
export function similarity(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export function hasCjk(text: string): boolean {
  return CJK.test(text);
}

export function shortHash(text: string, length = 8): string {
  return createHash("sha256").update(text).digest("hex").slice(0, length);
}

/** ASCII slug; empty when the text has no ASCII letters or digits. */
export function slugify(text: string, maxLength = 48): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= maxLength) return slug;
  const cut = slug.slice(0, maxLength);
  const lastDash = cut.lastIndexOf("-");
  return (lastDash > maxLength / 2 ? cut.slice(0, lastDash) : cut).replace(/-+$/g, "");
}

/** Truncate on a character boundary and mark it. */
export function clip(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/** First line, trimmed, clipped. */
export function firstLine(text: string, max = 120): string {
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  return clip(line.trim(), max);
}
