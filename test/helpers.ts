import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { KnowledgeBase } from "../src/core/kb.js";
import { createCard, DEFAULT_PERSONAL_POLICY } from "../src/core/lifecycle.js";
import type { Card, Kind, Policy, Scope, Trust } from "../src/core/types.js";

// Tests must never touch a real knowledge base or real transcripts.
process.env.TACITLY_HOME = join(tmpdir(), `tacitly-test-home-${process.pid}`);
delete process.env.TACITLY_KB;

export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
export const EXAMPLES = fileURLToPath(new URL("../examples/", import.meta.url));
export const NOW = new Date("2026-11-10T12:00:00Z");

const cleanup: string[] = [];
afterEach(async () => {
  while (cleanup.length) await rm(cleanup.pop()!, { recursive: true, force: true });
});

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tacitly-test-"));
  cleanup.push(dir);
  return dir;
}

export async function tempKb(scope: Scope = "personal", name?: string): Promise<KnowledgeBase> {
  const dir = await tempDir();
  process.env.TACITLY_USER = "tester";
  return KnowledgeBase.init(join(dir, name ?? "kb"), { scope, ...(name ? { name } : {}) });
}

export function card(
  overrides: Partial<Card> & { kind?: Kind; title?: string; trust?: Trust } = {},
  policy: Policy = DEFAULT_PERSONAL_POLICY,
  now: Date = NOW,
): Card {
  const base = createCard(
    {
      id: overrides.id ?? `${overrides.kind ?? "procedure"}-test`,
      kind: overrides.kind ?? "procedure",
      title: overrides.title ?? "Deploy the preview environment",
      summary: overrides.summary ?? "Run the deploy script with the preview flag.",
      body: overrides.body ?? "1. `./deploy.sh --preview`",
      scope: overrides.scope ?? "personal",
      tags: overrides.tags ?? ["deploy"],
      trust: overrides.trust ?? "observed",
    },
    policy,
    now,
  );
  return { ...base, ...overrides, fingerprint: base.fingerprint };
}
