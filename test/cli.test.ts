import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.js";
import { KnowledgeBase } from "../src/core/kb.js";
import { FIXTURES, tempDir } from "./helpers.js";

let output = "";
beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  });
  process.env.NO_COLOR = "1";
  process.env.TACITLY_USER = "tester";
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function run(...args: string[]): Promise<{ code: number; out: string }> {
  output = "";
  const code = await main(args);
  return { code, out: output };
}

describe("cli", () => {
  it("prints help and version", async () => {
    expect((await run("help")).out).toContain("tacitly <command>");
    expect((await run("--version")).out.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect((await run("help", "learn")).out).toContain("--no-llm");
    expect((await run("nope")).code).toBe(2);
  });

  it("explains a missing knowledge base instead of crashing", async () => {
    const dir = join(await tempDir(), "missing");
    const { code, out } = await run("list", "--kb", dir);
    expect(code).toBe(2);
    expect(out).toContain("tacitly init");
  });

  it("learns from fixtures and exports skills and AGENTS.md", async () => {
    const dir = await tempDir();
    const kbDir = join(dir, "kb");
    expect((await run("init", kbDir)).code).toBe(0);
    expect(KnowledgeBase.exists(kbDir)).toBe(true);
    // Point the sources at the fixtures; tests never read real transcripts.
    const configFile = join(kbDir, "tacitly.json");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    config.sources["claude-code"].dir = join(FIXTURES, "claude-code");
    config.sources.codex.dir = join(FIXTURES, "codex");
    await writeFile(configFile, JSON.stringify(config), "utf8");

    const learned = await run(
      "learn",
      "--kb",
      kbDir,
      "--provider",
      "replay",
      "--replay",
      join(FIXTURES, "replay.json"),
      "--since",
      "all",
      "--include-active",
    );
    expect(learned.code).toBe(0);
    expect(learned.out).toContain("2 session(s) processed");

    const inbox = await run("inbox", "--kb", kbDir);
    expect(inbox.out).toContain("npm publish fails with 402 for scoped packages");

    const pitfallId = "pitfall-npm-publish-fails-with-402-for-scoped-packages";
    expect((await run("accept", pitfallId, "--kb", kbDir)).out).toContain("active, reviewed");

    const search = await run("search", "publish", "scoped", "package", "--kb", kbDir);
    expect(search.out).toContain("Publish a scoped npm package");

    const skillsDir = join(dir, "skills");
    const exported = await run("export", "skills", "--out", skillsDir, "--kb", kbDir);
    expect(exported.code).toBe(0);
    expect(existsSync(join(skillsDir, "publish-a-scoped-npm-package", "SKILL.md"))).toBe(true);

    const agentsMd = join(dir, "AGENTS.md");
    await run("export", "agents-md", "--file", agentsMd, "--kb", kbDir);
    const block = await readFile(agentsMd, "utf8");
    expect(block).toContain("npm publish fails with 402");
    expect(block).toContain("Remember to always use --access public");

    const stats = await run("stats", "--kb", kbDir, "--json");
    expect(JSON.parse(stats.out).byKind.procedure).toBe(2);

    expect((await run("maintain", "--kb", kbDir)).code).toBe(0);
    expect((await run("reject", "pitfall-npm", "--kb", kbDir)).out).toContain("retired, rejected");
    expect(existsSync(join(kbDir, "rejected", `${pitfallId}.md`))).toBe(true);
  });

  it("rejects bad options with a usage error", async () => {
    const kb = join(await tempDir(), "kb");
    await run("init", kb);
    expect((await run("list", "--kb", kb, "--status", "weird")).code).toBe(2);
    expect((await run("learn", "--kb", kb, "--since", "yesterday-ish", "--no-llm")).code).toBe(2);
    expect((await run("export", "skills", "--kb", kb)).code).toBe(2);
  });
});
