import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRedactor } from "../src/core/redact.js";
import { ClaudeCodeSource, parseClaudeCodeTranscript } from "../src/ingest/claude-code.js";
import { CodexSource, inferStatus, parseCodexRollout } from "../src/ingest/codex.js";
import type { Episode } from "../src/ingest/episode.js";
import { humanText } from "../src/ingest/fs.js";
import { JsonlSource, parseEpisodeLines } from "../src/ingest/jsonl.js";
import { renderEpisode } from "../src/ingest/render.js";
import {
  detectSignals,
  followUps,
  isConfirmation,
  isCorrection,
  isExplicitMemory,
} from "../src/signals/detect.js";
import { EXAMPLES, FIXTURES } from "./helpers.js";

const CC_FILE = join(FIXTURES, "claude-code/-home-alex-code-acme-web/cc-session-1.jsonl");
const CODEX_FILE = join(
  FIXTURES,
  "codex/2026/11/02/rollout-2026-11-02T09-00-00-cx-session-1.jsonl",
);

describe("Claude Code transcripts", async () => {
  const episode = parseClaudeCodeTranscript(await readFile(CC_FILE, "utf8"), "fallback");

  it("reads session metadata", () => {
    expect(episode.id).toBe("cc-session-1");
    expect(episode.project).toBe("acme-web");
    expect(episode.title).toBe("Publish the UI package");
    expect(episode.source).toBe("claude-code");
  });

  it("keeps human words and drops harness injections, meta lines and sub-agents", () => {
    const user = episode.turns.filter((t) => t.role === "user").map((t) => t.text);
    expect(user).toEqual([
      "Please publish @acme/ui to npm",
      "Perfect, that works. Remember to always use --access public for scoped packages.",
    ]);
  });

  it("pairs tool calls with their results", () => {
    const tools = episode.turns.flatMap((t) => t.tools);
    expect(tools.map((t) => [t.name, t.status])).toEqual([
      ["Bash", "error"],
      ["Bash", "ok"],
    ]);
    expect(tools[0]!.output).toContain("402 Payment Required");
  });

  it("lists only top-level session files and filters by project", async () => {
    const source = new ClaudeCodeSource(join(FIXTURES, "claude-code"));
    const all = [];
    for await (const ref of source.list({})) all.push(ref);
    expect(all.map((r) => r.id)).toEqual(["cc-session-1"]);
    const none = [];
    for await (const ref of source.list({ project: "other-app" })) none.push(ref);
    expect(none).toEqual([]);
    const some = [];
    for await (const ref of source.list({ project: "acme-web" })) some.push(ref);
    expect(some).toHaveLength(1);
  });
});

describe("Codex rollouts", async () => {
  const episode = parseCodexRollout(await readFile(CODEX_FILE, "utf8"), "fallback");

  it("strips AGENTS.md, environment and IDE context from user turns", () => {
    expect(episode.id).toBe("cx-session-1");
    expect(episode.project).toBe("data-pipeline");
    const user = episode.turns.filter((t) => t.role === "user").map((t) => t.text);
    expect(user).toEqual(["Run the nightly ETL tests", "太好了，可以了"]);
  });

  it("infers tool status from exit codes", () => {
    const tools = episode.turns.flatMap((t) => t.tools);
    expect(tools.map((t) => [t.name, t.status])).toEqual([
      ["shell", "error"],
      ["exec", "ok"],
    ]);
    expect(inferStatus("no marker here")).toBe("unknown");
  });

  it("discovers rollouts recursively", async () => {
    const refs = [];
    for await (const ref of new CodexSource(join(FIXTURES, "codex")).list({})) refs.push(ref);
    expect(refs).toHaveLength(1);
  });
});

describe("episode files", () => {
  it("parses the open JSON Lines format", async () => {
    const source = new JsonlSource([join(EXAMPLES, "text-to-sql/episodes.jsonl")]);
    const refs = [];
    for await (const ref of source.list({})) refs.push(ref);
    const episodes = await source.load(refs[0]!);
    expect(episodes.map((e) => e.id)).toEqual(["sql-001", "sql-002", "sql-003"]);
    expect(episodes[0]!.turns[3]!.feedback).toEqual([{ rating: "up", by: "alice" }]);
    expect(episodes[0]!.turns.map((t) => t.index)).toEqual([1, 2, 3, 4]);
  });

  it("points at the broken line", () => {
    expect(() => parseEpisodeLines('{"id":"a","turns":[]}\n{"turns":[]}\n', "x.jsonl")).toThrow(
      /x\.jsonl:2/,
    );
  });
});

describe("humanText", () => {
  it("removes injected blocks and keeps the request", () => {
    expect(humanText("<system-reminder>x</system-reminder>  hello")).toBe("hello");
    expect(humanText("<task-notification>done</task-notification>")).toBe("");
    expect(humanText("look <pasted_content id=1>secret log</pasted_content> please")).toBe(
      "look [pasted content omitted] please",
    );
  });
});

describe("rendering", async () => {
  const episode = parseClaudeCodeTranscript(await readFile(CC_FILE, "utf8"), "x");

  it("numbers turns, shows tool errors and redacts secrets", () => {
    const r = renderEpisode(episode, { maxChars: 10_000, redactor: createRedactor() });
    expect(r.text).toContain("[T1 user] Please publish @acme/ui to npm");
    expect(r.text).toContain("ERROR: npm ERR! 402 Payment Required");
    expect(r.text).not.toContain("npm_FAKE");
    expect(r.findings.env_secret).toBe(1);
    expect(r.turns.size).toBe(episode.turns.length);
  });

  it("trims long sessions from the middle and says so", () => {
    const long = {
      ...episode,
      turns: Array.from({ length: 40 }, (_, i) => ({
        index: i + 1,
        role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
        text: `turn ${i + 1} ${"x".repeat(200)}`,
        tools: [],
        feedback: [],
      })),
    };
    const r = renderEpisode(long, { maxChars: 2_000, keep: new Set([20]) });
    expect(r.text.length).toBeLessThanOrEqual(2_100);
    expect(r.text).toMatch(/turns omitted/);
    expect(r.turns.has(1)).toBe(true);
    expect(r.turns.has(20)).toBe(true);
    expect(r.turns.has(40)).toBe(true);
  });
});

describe("signals", () => {
  it.each([
    ["Perfect, that works!", true],
    ["thanks", true],
    ["太好了，可以了", true],
    ["没问题", true],
    ["thanks, but it still fails", false],
    ["不行，还是报错", false],
    ["Thanks for the summary. Now please rewrite the whole thing in Rust and add tests", false],
  ])("confirmation %s → %s", (text, expected) => {
    expect(isConfirmation(text)).toBe(expected);
  });

  it.each([
    ["No, use pnpm instead", true],
    ["不是 npm，是 pnpm", true],
    ["Please add a test", false],
    ["把标题改成蓝色", false],
  ])("correction %s → %s", (text, expected) => {
    expect(isCorrection(text)).toBe(expected);
  });

  it.each([
    ["Remember to run the linter before committing", true],
    ["From now on, answer in English", true],
    ["以后 GMV 一律按净额口径", true],
    ["以后再说吧", false],
    ["It never works on Fridays", false],
  ])("explicit memory %s → %s", (text, expected) => {
    expect(isExplicitMemory(text)).toBe(expected);
  });

  it("detects recoveries, approvals and knowledge use in a session", async () => {
    const episode = parseClaudeCodeTranscript(await readFile(CC_FILE, "utf8"), "x");
    const kinds = detectSignals(episode).map((s) => `${s.kind}@T${s.turn}`);
    expect(kinds).toEqual(["failure_recovery@T2", "confirmation@T3", "explicit_memory@T3"]);
  });

  it("links knowledge lookups to what the person said afterwards", () => {
    const episode: Episode = {
      id: "e",
      source: "t",
      turns: [
        { index: 1, role: "user", text: "deploy it", tools: [], feedback: [] },
        {
          index: 2,
          role: "assistant",
          text: "",
          feedback: [],
          tools: [
            {
              id: "1",
              name: "mcp__tacitly__search_knowledge",
              input: '{"query":"deploy"}',
              output: '{"results":[{"id":"procedure-deploy"}]}',
              status: "ok",
            },
          ],
        },
        { index: 3, role: "user", text: "that worked, thanks", tools: [], feedback: [] },
      ],
    };
    const signals = detectSignals(episode);
    expect(followUps(episode, signals)).toEqual([
      { id: "procedure-deploy", followedBy: "confirmation" },
    ]);
  });
});
