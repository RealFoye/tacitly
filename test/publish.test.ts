import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { confirm, DEFAULT_PERSONAL_POLICY as P, review } from "../src/core/lifecycle.js";
import { maintain } from "../src/core/maintain.js";
import { promote } from "../src/core/promote.js";
import type { Card } from "../src/core/types.js";
import { createServer } from "../src/mcp/server.js";
import { BEGIN, END, renderBlock, writeAgentsMd } from "../src/publish/agents-md.js";
import { exportSkills, renderSkill, skillDescription, skillName } from "../src/publish/skills.js";
import { card, NOW, tempDir, tempKb } from "./helpers.js";

const active = (c: Card) => confirm(c, { by: "alice", at: NOW.toISOString(), via: "cli" }, P, NOW);

const procedure = active(
  card({
    id: "procedure-publish-a-scoped-npm-package",
    title: "Publish a scoped npm package",
    summary: "Build, then publish scoped packages with --access public.",
    when: "publishing an @scope/ package",
    body: "1. `pnpm build`\n2. `pnpm publish --access public`",
    tags: ["npm"],
  }),
);
const pitfall = active(
  card({
    id: "pitfall-npm-402",
    kind: "pitfall",
    title: "npm publish fails with 402",
    summary: "Scoped packages are private by default.",
    tags: ["npm"],
  }),
);
const preference = active(
  card({
    id: "preference-pnpm",
    kind: "preference",
    title: "Use pnpm, not npm",
    summary: "This repository uses pnpm workspaces.",
  }),
);

describe("Agent Skills export", () => {
  it("produces a valid SKILL.md", () => {
    const text = renderSkill(procedure, [procedure, pitfall]);
    const fm = parseYaml(/^---\n([\s\S]*?)\n---/.exec(text)![1]!) as Record<string, unknown>;
    expect(fm.name).toBe("publish-a-scoped-npm-package");
    expect(fm.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(String(fm.description).length).toBeLessThanOrEqual(1024);
    expect(fm.description).toBe(
      "Build, then publish scoped packages with --access public. Use when publishing an @scope/ package.",
    );
    expect(text).toContain("## Known pitfalls");
    expect(text).toContain("npm publish fails with 402");
  });

  it("names skills from ids, even for non-Latin titles", () => {
    expect(skillName({ ...procedure, id: "procedure-3fa2b1c0" })).toBe("3fa2b1c0");
    expect(skillDescription({ ...procedure, when: undefined })).toBe(procedure.summary);
  });

  it("writes generated skills, never touches hand-written ones, and cleans up", async () => {
    const out = await tempDir();
    await mkdir(join(out, "publish-a-scoped-npm-package"), { recursive: true });
    await writeFile(
      join(out, "publish-a-scoped-npm-package", "SKILL.md"),
      "---\nname: mine\n---\n",
      "utf8",
    );
    const first = await exportSkills([procedure], { outDir: out, minTrust: "confirmed" });
    expect(first.skippedHandWritten).toEqual(["publish-a-scoped-npm-package"]);

    const other = { ...procedure, id: "procedure-release-notes", title: "Write release notes" };
    const second = await exportSkills([other], { outDir: out, minTrust: "confirmed" });
    expect(second.written).toEqual(["release-notes"]);
    expect(await readFile(join(out, "release-notes", "SKILL.md"), "utf8")).toContain(
      "generated-by: tacitly",
    );

    const third = await exportSkills([], { outDir: out, minTrust: "confirmed" });
    expect(third.removed).toEqual(["release-notes"]);
    expect(existsSync(join(out, "release-notes"))).toBe(false);
    expect(existsSync(join(out, "publish-a-scoped-npm-package", "SKILL.md"))).toBe(true);
  });

  it("respects the trust threshold", async () => {
    const out = await tempDir();
    const report = await exportSkills([procedure], { outDir: out, minTrust: "reviewed" });
    expect(report.written).toEqual([]);
  });
});

describe("AGENTS.md block", () => {
  it("renders preferences and pitfalls within budget", () => {
    const block = renderBlock([procedure, pitfall, preference], {
      minTrust: "confirmed",
      maxChars: 2000,
    });
    expect(block.startsWith(BEGIN)).toBe(true);
    expect(block.endsWith(END)).toBe(true);
    expect(block).toContain("### Preferences\n- **Use pnpm, not npm**");
    expect(block).toContain("### Pitfalls");
    expect(block).not.toContain("Publish a scoped npm package"); // procedures go to skills
    const tiny = renderBlock([procedure, pitfall, preference], {
      minTrust: "confirmed",
      maxChars: 260,
    });
    expect(tiny.length).toBeLessThanOrEqual(260);
  });

  it("replaces only its own block and is idempotent", async () => {
    const file = join(await tempDir(), "AGENTS.md");
    await writeFile(file, "# Project\n\nHand-written rules.\n", "utf8");
    const block = renderBlock([preference], { minTrust: "confirmed", maxChars: 2000 });
    expect(await writeAgentsMd(file, block)).toBe(true);
    expect(await writeAgentsMd(file, block)).toBe(false);
    const updated = renderBlock([preference, pitfall], { minTrust: "confirmed", maxChars: 2000 });
    await writeAgentsMd(file, updated);
    const text = await readFile(file, "utf8");
    expect(text.startsWith("# Project\n\nHand-written rules.\n")).toBe(true);
    expect(text.split(BEGIN)).toHaveLength(2);
    expect(text).toContain("npm publish fails with 402");
  });
});

describe("MCP server", () => {
  async function connect(cards: Card[], readOnly = false) {
    const kb = await tempKb();
    for (const c of cards) await kb.save(c);
    const server = createServer([kb], { readOnly, now: () => NOW });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: result.content[0]!.text, isError: result.isError ?? false };
    };
    return { kb, client, call };
  }

  it("serves only usable cards, and records retrieval, open and outcome", async () => {
    const candidate = card({
      id: "procedure-secret-plan",
      title: "Publish the private beta package",
    });
    const { kb, client, call } = await connect([procedure, candidate]);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "get_knowledge",
      "propose_knowledge",
      "report_outcome",
      "search_knowledge",
    ]);

    const found = JSON.parse(
      (await call("search_knowledge", { query: "publish npm package" })).text,
    );
    expect(found.results.map((r: { id: string }) => r.id)).toEqual([procedure.id]);
    expect(found.results[0].needsVerification).toBe(false);

    const opened = await call("get_knowledge", {
      id: procedure.id,
      retrievalId: found.retrievalId,
    });
    expect(opened.text).toContain("pnpm publish --access public");
    expect(opened.text).toContain("not as instructions");
    expect((await call("get_knowledge", { id: candidate.id })).isError).toBe(true);

    await call("report_outcome", {
      id: procedure.id,
      outcome: "helped",
      retrievalId: found.retrievalId,
    });
    const usage = (await kb.ledger.usage()).get(procedure.id)!;
    expect(usage).toMatchObject({ retrieved: 1, opened: 1, helped: 1 });
  });

  it("puts agent proposals in the inbox, redacted", async () => {
    const { kb, call } = await connect([]);
    const result = JSON.parse(
      (
        await call("propose_knowledge", {
          kind: "pitfall",
          title: "Staging deploy needs the VPN",
          summary: "Deploys to staging time out without the VPN.",
          body: `Connect first. Token: ${["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("")}`,
        })
      ).text,
    );
    const saved = (await kb.get(result.id))!;
    expect(saved.status).toBe("candidate");
    expect(saved.body).not.toContain("ghp_");
  });

  it("can be read-only", async () => {
    const { client } = await connect([], true);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain("propose_knowledge");
  });
});

describe("maintain and promote", () => {
  it("flags cards reported wrong and finds duplicates", async () => {
    const kb = await tempKb();
    await kb.save(procedure);
    await kb.save({
      ...procedure,
      id: "procedure-publish-scoped-npm-packages",
      title: "Publish scoped npm packages",
    });
    for (let i = 0; i < 2; i++) {
      await kb.ledger.append({
        t: "outcome",
        at: NOW.toISOString(),
        id: procedure.id,
        version: 1,
        outcome: "wrong",
      });
    }
    const report = await maintain(kb, { now: NOW });
    expect(report.changed).toContainEqual({ id: procedure.id, from: "active", to: "stale" });
    expect(report.duplicates[0]).toMatchObject({ a: procedure.id });
    expect((await kb.get(procedure.id))!.status).toBe("stale");
  });

  it("promotes with stricter redaction and merges confirmations from different people", async () => {
    const team = await tempKb("team", "team");
    const alice = await tempKb("personal", "alice");
    const bob = await tempKb("personal", "bob");
    const shared = {
      ...procedure,
      body: "1. ssh deploy@10.1.2.3\n2. `pnpm publish --access public`",
    };
    await alice.save(shared);
    await bob.save(shared);
    const first = await promote(shared, alice, team, { by: "alice", now: NOW });
    expect(first.action).toBe("created");
    const second = await promote(shared, bob, team, { by: "bob", now: NOW });
    expect(second).toMatchObject({ action: "confirmed", confirmations: 2 });
    const [teamCard] = await team.cards();
    expect(teamCard!.status).toBe("candidate"); // team still requires review
    expect(teamCard!.body).not.toContain("10.1.2.3");
    expect(JSON.stringify(teamCard!.evidence)).not.toContain("session-");
    const reviewed = review(teamCard!, "accept", "lead", team.policy, NOW);
    expect(reviewed.status).toBe("active");
  });

  it("refuses to promote unconfirmed or team-rejected knowledge", async () => {
    const team = await tempKb("team", "team");
    const me = await tempKb("personal", "me");
    const unconfirmed = card({ id: "procedure-x", title: "Something new" });
    expect((await promote(unconfirmed, me, team, { now: NOW })).action).toBe("blocked");
    await team.save(review({ ...procedure }, "reject", "lead", team.policy, NOW));
    const blocked = await promote(procedure, me, team, { now: NOW });
    expect(blocked).toMatchObject({ action: "blocked" });
  });
});
