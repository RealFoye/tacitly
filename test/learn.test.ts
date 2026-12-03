import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PERSONAL_POLICY, review } from "../src/core/lifecycle.js";
import type { Card } from "../src/core/types.js";
import { verifyExtraction } from "../src/distill/candidate.js";
import { learn } from "../src/distill/learn.js";
import { decide } from "../src/distill/merge.js";
import { buildUserPrompt, SYSTEM_PROMPT } from "../src/distill/prompt.js";
import { extractJsonObject } from "../src/distill/providers/command.js";
import { ReplayProvider } from "../src/distill/providers/replay.js";
import type { ExtractionProvider } from "../src/distill/providers/types.js";
import { ProviderError } from "../src/distill/providers/types.js";
import { extractByRules, memoryStatements } from "../src/distill/rules.js";
import { ClaudeCodeSource, parseClaudeCodeTranscript } from "../src/ingest/claude-code.js";
import { CodexSource } from "../src/ingest/codex.js";
import { JsonlSource } from "../src/ingest/jsonl.js";
import { renderEpisode } from "../src/ingest/render.js";
import { detectSignals } from "../src/signals/detect.js";
import { card, EXAMPLES, FIXTURES, NOW, tempKb } from "./helpers.js";

const replay = () => new ReplayProvider(join(FIXTURES, "replay.json"));
const ccSource = () => new ClaudeCodeSource(join(FIXTURES, "claude-code"));
const codexSource = () => new CodexSource(join(FIXTURES, "codex"));
const byId = (cards: Card[]) => new Map(cards.map((c) => [c.title, c]));

describe("rules extraction", () => {
  it("learns explicit statements as confirmed preferences", async () => {
    const episode = parseClaudeCodeTranscript(
      await readFile(
        join(FIXTURES, "claude-code/-home-alex-code-acme-web/cc-session-1.jsonl"),
        "utf8",
      ),
      "x",
    );
    const candidates = extractByRules(episode, detectSignals(episode), "tester");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      kind: "preference",
      title: "Remember to always use --access public for scoped packages.",
      trust: "confirmed",
      confirmedBy: "tester",
    });
  });

  it("ignores questions and keeps only the remembered sentence", () => {
    expect(memoryStatements("Can you always use tabs?")).toEqual([]);
    expect(memoryStatements("Looks good. From now on, run lint before commit. Thanks")).toEqual([
      "From now on, run lint before commit.",
    ]);
  });
});

describe("model extraction is evidence-gated", async () => {
  const episode = parseClaudeCodeTranscript(
    await readFile(
      join(FIXTURES, "claude-code/-home-alex-code-acme-web/cc-session-1.jsonl"),
      "utf8",
    ),
    "x",
  );
  const signals = detectSignals(episode);
  const rendered = renderEpisode(episode, { maxChars: 50_000 });
  const item = {
    kind: "procedure" as const,
    title: "Publish",
    summary: "s",
    when: "",
    body: "b",
    tags: ["NPM", "npm", "Release Flow"],
    general: true,
    confirmed_by_user: true,
    same_as: "",
    evidence: [{ turn: 2, quote: "Scoped packages are private by default." }],
  };
  const ctx = { episode, rendered, signals, actor: "tester", maxItems: 5 };

  it("keeps items whose quote is in the cited turn", () => {
    const { candidates, dropped } = verifyExtraction([item], ctx);
    expect(dropped).toEqual([]);
    expect(candidates[0]!.tags).toEqual(["npm", "release-flow"]);
    expect(candidates[0]!.trust).toBe("confirmed");
  });

  it("drops items whose quote cannot be found", () => {
    const { candidates, dropped } = verifyExtraction(
      [{ ...item, evidence: [{ turn: 1, quote: "Scoped packages are private by default." }] }],
      ctx,
    );
    expect(candidates).toEqual([]);
    expect(dropped[0]!.reason).toMatch(/evidence/);
  });

  it("does not believe a claimed confirmation without a confirmation signal", () => {
    const { candidates } = verifyExtraction([item], { ...ctx, signals: [] });
    expect(candidates[0]!.trust).toBe("observed");
  });
});

describe("merging", () => {
  it("merges restatements, suppresses rejected ideas, creates new ones", () => {
    const existing = card({ id: "procedure-deploy", title: "Deploy the preview environment" });
    const rejected = review(
      card({ id: "procedure-bad", title: "Force push to main to deploy" }),
      "reject",
      "r",
      DEFAULT_PERSONAL_POLICY,
      NOW,
    );
    const base = {
      kind: "procedure" as const,
      summary: "",
      body: "",
      tags: [],
      general: true,
      trust: "observed" as const,
      evidence: [],
      origin: "model" as const,
    };
    expect(
      decide({ ...base, title: "Deploy the preview environment quickly" }, [existing]).action,
    ).toBe("merge");
    expect(decide({ ...base, title: "Force push to main to deploy" }, [rejected]).action).toBe(
      "suppress",
    );
    expect(decide({ ...base, title: "Rotate the database password" }, [existing]).action).toBe(
      "create",
    );
  });
});

describe("prompt", () => {
  it("keeps the system prompt stable and puts variable data in the user turn", () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    const prompt = buildUserPrompt({
      transcript: "[T1 user] hi",
      known: [{ id: "procedure-known", kind: "procedure", title: "Known card" }],
      signals: [{ kind: "confirmation", turn: 3 }],
      maxItems: 4,
    });
    expect(prompt).toContain("at most 4 items");
    expect(prompt).toContain("- [procedure-known] (procedure) Known card");
    expect(prompt).toContain("T3: confirmation");
    expect(prompt).toContain("<transcript>\n[T1 user] hi\n</transcript>");
  });

  it("extracts JSON from chatty command output", () => {
    expect(extractJsonObject('Sure!\n```json\n{"items": []}\n```')).toEqual({ items: [] });
    expect(() => extractJsonObject("no json")).toThrow(ProviderError);
  });
});

describe("learn (end to end)", () => {
  it("turns sessions into cards, with trust gated by evidence", async () => {
    const kb = await tempKb();
    const report = await learn(kb, {
      sources: [ccSource(), codexSource()],
      provider: replay(),
      includeActive: true,
      now: NOW,
    });
    expect(report.errors).toEqual([]);
    expect(report.sessionsProcessed).toBe(2);
    expect(report.dropped.map((d) => d.title)).toEqual(["Invented item"]);

    const cards = byId(await kb.cards());
    const procedure = cards.get("Publish a scoped npm package")!;
    expect(procedure).toMatchObject({ kind: "procedure", trust: "confirmed", status: "active" });
    expect(procedure.project).toBeUndefined(); // general knowledge
    const pitfall = cards.get("npm publish fails with 402 for scoped packages")!;
    expect(pitfall).toMatchObject({ trust: "observed", status: "candidate" });
    const preference = cards.get("Remember to always use --access public for scoped packages.")!;
    expect(preference).toMatchObject({ kind: "preference", trust: "confirmed", status: "active" });
    const uv = cards.get("Run the ETL tests through uv")!;
    expect(uv).toMatchObject({ trust: "confirmed", project: "data-pipeline" });

    // Secrets never reach card files.
    for (const c of cards.values()) expect(JSON.stringify(c)).not.toContain("npm_FAKE");
  });

  it("does not process the same session twice", async () => {
    const kb = await tempKb();
    const options = { sources: [ccSource()], provider: replay(), includeActive: true, now: NOW };
    await learn(kb, options);
    const again = await learn(kb, options);
    expect(again.sessionsProcessed).toBe(0);
    expect(again.skippedUnchanged).toBeGreaterThan(0);
    expect((await kb.cards()).length).toBe(3);
  });

  it("skips sessions that may still be running", async () => {
    const kb = await tempKb();
    const modified = (
      await stat(join(FIXTURES, "claude-code/-home-alex-code-acme-web/cc-session-1.jsonl"))
    ).mtime;
    const report = await learn(kb, {
      sources: [ccSource()],
      provider: replay(),
      now: new Date(modified.getTime() + 60_000), // one minute after the last write
    });
    expect(report.skippedActive).toBe(1);
    expect(report.sessionsProcessed).toBe(0);
  });

  it("writes nothing in a dry run", async () => {
    const kb = await tempKb();
    const report = await learn(kb, {
      sources: [ccSource()],
      provider: replay(),
      includeActive: true,
      dryRun: true,
      now: NOW,
    });
    expect(report.created).toHaveLength(3);
    expect(await kb.cards()).toEqual([]);
    expect(await kb.ledger.read()).toEqual([]);
  });

  it("works without a model (rules only)", async () => {
    const kb = await tempKb();
    const report = await learn(kb, {
      sources: [ccSource()],
      provider: null,
      includeActive: true,
      now: NOW,
    });
    expect(report.created).toHaveLength(1);
  });

  it("retries later on temporary provider errors but not on permanent ones", async () => {
    const failing = (retryable: boolean): ExtractionProvider => ({
      name: "failing",
      extract: async () => {
        throw new ProviderError("boom", { retryable });
      },
    });
    const kb = await tempKb();
    const base = { sources: [ccSource()], includeActive: true, now: NOW };
    const first = await learn(kb, { ...base, provider: failing(true) });
    expect(first.errors).toHaveLength(1);
    const second = await learn(kb, { ...base, provider: failing(false) });
    expect(second.errors).toHaveLength(1); // retried
    const third = await learn(kb, { ...base, provider: failing(false) });
    expect(third.errors).toHaveLength(0); // permanent failure is not retried
  });

  it("stops the run on fatal errors without marking anything processed", async () => {
    let calls = 0;
    const unauthenticated: ExtractionProvider = {
      name: "no-credentials",
      extract: async () => {
        calls++;
        throw new ProviderError("authentication failed", { fatal: true });
      },
    };
    const kb = await tempKb();
    const report = await learn(kb, {
      sources: [ccSource(), codexSource()],
      provider: unauthenticated,
      includeActive: true,
      now: NOW,
    });
    expect(calls).toBe(1);
    expect(report.errors).toEqual([{ session: "(run stopped)", message: "authentication failed" }]);
    // Nothing was marked processed, so a later run with credentials learns everything.
    const retry = await learn(kb, {
      sources: [ccSource(), codexSource()],
      provider: replay(),
      includeActive: true,
      now: NOW,
    });
    expect(retry.sessionsProcessed).toBe(2);
  });

  it("does not auto-activate rule-like phrases from ordinary task descriptions", async () => {
    const kb = await tempKb();
    const episode = {
      id: "weak",
      source: "t",
      turns: [
        {
          index: 1,
          role: "user" as const,
          text: "Write a cache helper that will always use UTC timestamps.",
          tools: [],
          feedback: [],
        },
        { index: 2, role: "assistant" as const, text: "Done.", tools: [], feedback: [] },
        {
          index: 3,
          role: "user" as const,
          text: "From now on, run the linter before committing.",
          tools: [],
          feedback: [],
        },
      ],
    };
    const candidates = extractByRules(episode, detectSignals(episode), "tester");
    expect(candidates.map((c) => [c.title, c.trust])).toEqual([
      ["Write a cache helper that will always use UTC timestamps.", "observed"],
      ["From now on, run the linter before committing.", "confirmed"],
    ]);
    expect(kb).toBeDefined();
  });

  it("accumulates independent confirmations from different people (team example)", async () => {
    const team = await tempKb("team", "sales-team");
    const report = await learn(team, {
      sources: [new JsonlSource([join(EXAMPLES, "text-to-sql/episodes.jsonl")])],
      provider: new ReplayProvider(join(EXAMPLES, "text-to-sql/replay.json")),
      includeActive: true,
      now: NOW,
    });
    expect(report.errors).toEqual([]);
    expect(report.redactions).toBeGreaterThan(0);
    const cards = byId(await team.cards());
    const pitfall = cards.get("sales_orders 没有 region 字段，按区域统计需关联 dim_store")!;
    expect(pitfall.id).toBe("pitfall-sales-orders-region-dim-store");
    expect(pitfall.observations).toBe(2);
    expect([...new Set(pitfall.confirmations.map((c) => c.by))].sort()).toEqual(["alice", "carol"]);
    // Team policy: confirmed is not enough, a reviewer must accept.
    expect(pitfall.status).toBe("candidate");
    expect(cards.has("华东 means the East China sales region")).toBe(false);
    const gmv = [...cards.values()].find((c) => c.kind === "preference")!;
    expect(gmv.confirmations[0]!.by).toBe("bob");
    // The session that looked the pitfall up and was approved afterwards is recorded.
    const uses = (await team.ledger.read()).filter((e) => e.t === "session_use");
    expect(uses).toEqual([
      expect.objectContaining({
        id: "pitfall-sales-orders-region-dim-store",
        followedBy: "confirmation",
      }),
    ]);
    for (const c of cards.values()) expect(JSON.stringify(c)).not.toContain("S3cretPass");
  });
});
