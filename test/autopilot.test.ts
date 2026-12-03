/**
 * Learning without clicks: knowledge that keeps recurring and keeps working is
 * validated by the machine; knowledge that keeps failing is taken back; one-off
 * candidates expire. None of it needs a person.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyOutcomes,
  autoValidate,
  changeContent,
  confirm,
  expireCandidate,
  machineEvidence,
  observeAgain,
  DEFAULT_PERSONAL_POLICY as P,
  DEFAULT_TEAM_POLICY as T,
} from "../src/core/lifecycle.js";
import { maintain } from "../src/core/maintain.js";
import { search } from "../src/core/search.js";
import type { Evidence } from "../src/core/types.js";
import { learn } from "../src/distill/learn.js";
import { ReplayProvider } from "../src/distill/providers/replay.js";
import type { Episode } from "../src/ingest/episode.js";
import { JsonlSource } from "../src/ingest/jsonl.js";
import { detectSignals, followUps, outcomeAfter } from "../src/signals/detect.js";
import { card, NOW, tempDir, tempKb } from "./helpers.js";

const ev = (session: string, day: string, outcome: Evidence["outcome"]): Evidence => ({
  source: "s",
  session,
  at: `${day}T10:00:00Z`,
  signal: "success",
  outcome,
});

describe("path outcomes (judged without a person)", () => {
  const episode = (turns: Omit<Episode["turns"][number], "index">[]): Episode => ({
    id: "e",
    source: "t",
    turns: turns.map((t, i) => ({ ...t, index: i + 1 })),
  });
  const tool = (status: "ok" | "error") => ({ id: "x", name: "Bash", input: "", status });

  it("counts a silent success when the last tool call worked and nobody objected", () => {
    const e = episode([
      { role: "user", text: "run the tests", tools: [], feedback: [] },
      { role: "assistant", text: "", tools: [tool("error"), tool("ok")], feedback: [] },
      { role: "user", text: "now update the changelog", tools: [], feedback: [] },
    ]);
    expect(outcomeAfter(e, detectSignals(e), 2)).toBe("success");
  });

  it("counts a failure when the last tool call failed", () => {
    const e = episode([
      { role: "user", text: "run the tests", tools: [], feedback: [] },
      { role: "assistant", text: "", tools: [tool("ok"), tool("error")], feedback: [] },
    ]);
    expect(outcomeAfter(e, detectSignals(e), 2)).toBe("failure");
  });

  it("lets the person's reaction override the tools", () => {
    const e = episode([
      { role: "user", text: "deploy it", tools: [], feedback: [] },
      { role: "assistant", text: "", tools: [tool("ok")], feedback: [] },
      { role: "user", text: "No, that is the wrong environment", tools: [], feedback: [] },
    ]);
    expect(outcomeAfter(e, detectSignals(e), 2)).toBe("failure");
    const liked = episode([
      { role: "user", text: "summarise", tools: [], feedback: [] },
      { role: "assistant", text: "done", tools: [], feedback: [{ rating: "up" }] },
    ]);
    expect(outcomeAfter(liked, detectSignals(liked), 2)).toBe("success");
  });

  it("says unknown when there is nothing to judge", () => {
    const e = episode([
      { role: "user", text: "what is a monad", tools: [], feedback: [] },
      { role: "assistant", text: "a monoid in…", tools: [], feedback: [] },
    ]);
    expect(outcomeAfter(e, detectSignals(e), 2)).toBe("unknown");
  });

  it("reports silent success after a knowledge lookup", () => {
    const e = episode([
      { role: "user", text: "release it", tools: [], feedback: [] },
      {
        role: "assistant",
        text: "",
        feedback: [],
        tools: [
          {
            id: "1",
            name: "mcp__tacitly__search_knowledge",
            input: "{}",
            output: '{"results":[{"id":"procedure-release"}]}',
            status: "ok",
          },
          tool("ok"),
        ],
      },
    ]);
    expect(followUps(e, detectSignals(e))).toEqual([
      { id: "procedure-release", followedBy: "success" },
    ]);
  });
});

describe("auto-validation rules", () => {
  const recurring = () =>
    card({
      observations: 3,
      evidence: [
        ev("1", "2026-11-01", "success"),
        ev("2", "2026-11-02", "success"),
        ev("3", "2026-11-02", "unknown"),
      ],
    });

  it("validates knowledge that recurred on different days and worked", () => {
    const c = autoValidate(recurring(), undefined, P, NOW);
    expect(c.trust).toBe("validated");
    expect(c.status).toBe("active"); // personal policy serves validated knowledge
    expect(c.reviewBy).toBeDefined();
  });

  it("does not count a single day of retries as recurrence", () => {
    const sameDay = card({
      observations: 3,
      evidence: [
        ev("1", "2026-11-01", "success"),
        ev("2", "2026-11-01", "success"),
        ev("3", "2026-11-01", "success"),
      ],
    });
    expect(autoValidate(sameDay, undefined, P, NOW).trust).toBe("observed");
  });

  it("does not validate when failures keep up with successes", () => {
    const mixed = card({
      observations: 4,
      evidence: [
        ev("1", "2026-11-01", "success"),
        ev("2", "2026-11-02", "failure"),
        ev("3", "2026-11-03", "success"),
        ev("4", "2026-11-04", "failure"),
      ],
    });
    expect(autoValidate(mixed, undefined, P, NOW).trust).toBe("observed");
  });

  it("validates knowledge that proved itself in later sessions", () => {
    const once = card({ evidence: [ev("1", "2026-11-01", "unknown")] });
    const tally = {
      helped: 0,
      wrong: 0,
      notApplicable: 0,
      succeededAfterUse: 2,
      failedAfterUse: 0,
    };
    expect(autoValidate(once, tally, P, NOW).trust).toBe("validated");
    expect(autoValidate(once, { ...tally, failedAfterUse: 1 }, P, NOW).trust).toBe("observed");
  });

  it("only ranks the queue for teams: a reviewer still decides", () => {
    const c = autoValidate(card({ ...recurring() }, T), undefined, T, NOW);
    expect(c.trust).toBe("validated");
    expect(c.status).toBe("candidate");
  });

  it("never touches cards a person already vouched for or rejected", () => {
    const confirmed = confirm(recurring(), { by: "a", at: NOW.toISOString(), via: "cli" }, P, NOW);
    expect(autoValidate(confirmed, undefined, P, NOW)).toBe(confirmed);
    expect(
      autoValidate({ ...recurring(), trust: "rejected", status: "retired" }, undefined, P, NOW)
        .trust,
    ).toBe("rejected");
  });

  it("can be switched off", () => {
    const off = { ...P, autoValidate: { ...P.autoValidate, enabled: false } };
    expect(autoValidate(recurring(), undefined, off, NOW).trust).toBe("observed");
  });

  it("does not let evidence for old wording validate new wording", () => {
    const edited = changeContent(recurring(), { body: "Completely different advice." }, P, NOW);
    expect(machineEvidence(edited).sessions).toBe(0);
    expect(autoValidate(edited, undefined, P, NOW).trust).toBe("observed");
  });

  it("takes machine validation back when the knowledge keeps failing", () => {
    const validated = autoValidate(recurring(), undefined, P, NOW);
    const failing = {
      helped: 0,
      wrong: 0,
      notApplicable: 0,
      succeededAfterUse: 0,
      failedAfterUse: 2,
    };
    const back = applyOutcomes(validated, failing, P, NOW);
    expect(back.trust).toBe("observed");
    expect(back.status).toBe("candidate");
    // A person's confirmation is not taken back by the machine; it only flags it.
    const confirmed = confirm(card(), { by: "a", at: NOW.toISOString(), via: "cli" }, P, NOW);
    const flagged = applyOutcomes(confirmed, failing, P, NOW);
    expect(flagged.trust).toBe("confirmed");
    expect(flagged.status).toBe("stale");
  });

  it("expires one-off candidates, and brings them back if they recur", () => {
    const old = card({
      evidence: [ev("1", "2026-08-01", "success")],
      updated: "2026-08-01T10:00:00Z",
    });
    const expired = expireCandidate(old, P, NOW);
    expect(expired.status).toBe("retired");
    expect(expired.trust).toBe("observed");
    const back = observeAgain(expired, ev("2", "2026-11-09", "success"), P, NOW);
    expect(back.status).toBe("candidate");
    expect(back.observations).toBe(2);
    const recent = card({ evidence: [ev("1", "2026-11-01", "success")] });
    expect(expireCandidate(recent, P, NOW).status).toBe("candidate");
  });
});

describe("learn on autopilot (no clicks anywhere)", () => {
  const session = (id: string, day: string, title: string): Record<string, unknown> => ({
    id,
    source: "agent",
    project: "data-pipeline",
    startedAt: `${day}T09:00:00Z`,
    endedAt: `${day}T09:05:00Z`,
    turns: [
      { role: "user", text: "Run the ETL tests" },
      {
        role: "assistant",
        text: `${title}: plain pytest misses project dependencies, so use uv run pytest.`,
        tools: [
          {
            name: "shell",
            input: "pytest tests/etl",
            status: "error",
            output: "ModuleNotFoundError",
          },
          { name: "shell", input: "uv run pytest tests/etl", status: "ok", output: "12 passed" },
        ],
      },
      { role: "user", text: "Now add a test for the loader" },
    ],
  });

  async function setup(days: string[]) {
    const dir = await tempDir();
    const episodes = days.map((d, i) =>
      session(`s${i + 1}`, d, ["Note", "Reminder", "Again"][i] ?? "Note"),
    );
    const file = join(dir, "episodes.jsonl");
    await writeFile(file, `${episodes.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
    const item = (same_as: string, title: string) => ({
      kind: "procedure",
      title,
      summary: "Run pytest via uv run so project dependencies are available.",
      when: "running the ETL tests",
      body: "Run `uv run pytest tests/etl`.",
      tags: ["python", "tests"],
      general: false,
      confirmed_by_user: false,
      same_as,
      evidence: [
        { turn: 2, quote: "plain pytest misses project dependencies, so use uv run pytest" },
      ],
    });
    const replay = {
      "agent:s1": { items: [item("", "Run the ETL tests through uv")] },
      // Different wording each time: linking happens by id, not by similar titles.
      "agent:s2": {
        items: [item("procedure-run-the-etl-tests-through-uv", "Use uv to execute test suite")],
      },
      "agent:s3": {
        items: [item("procedure-run-the-etl-tests-through-uv", "Pytest needs uv run here")],
      },
    };
    const replayFile = join(dir, "replay.json");
    await writeFile(replayFile, JSON.stringify(replay), "utf8");
    return { source: new JsonlSource([file]), provider: new ReplayProvider(replayFile) };
  }

  it("validates and serves knowledge that recurred and worked, without anyone clicking", async () => {
    const kb = await tempKb();
    const { source, provider } = await setup(["2026-11-03", "2026-11-05", "2026-11-06"]);
    const report = await learn(kb, { sources: [source], provider, includeActive: true, now: NOW });
    expect(report.errors).toEqual([]);
    expect(report.created).toEqual(["procedure-run-the-etl-tests-through-uv"]);
    expect(report.maintenance?.validated).toEqual(["procedure-run-the-etl-tests-through-uv"]);

    const [learned] = await kb.cards();
    expect(learned).toMatchObject({ trust: "validated", status: "active", observations: 3 });
    expect(learned!.confirmations).toEqual([]); // nobody clicked anything
    expect(learned!.evidence.every((e) => e.outcome === "success")).toBe(true);

    const [hit] = search(await kb.cards(), "how do I run the ETL tests", { now: NOW });
    expect(hit?.card.id).toBe(learned!.id);
    expect(hit?.needsVerification).toBe(true); // machine-validated, not person-checked
  });

  it("keeps waiting when the knowledge has only been seen on one day", async () => {
    const kb = await tempKb();
    const { source, provider } = await setup(["2026-11-03", "2026-11-03", "2026-11-03"]);
    const report = await learn(kb, { sources: [source], provider, includeActive: true, now: NOW });
    expect(report.maintenance?.validated).toEqual([]);
    expect((await kb.cards())[0]).toMatchObject({ trust: "observed", status: "candidate" });
  });

  it("takes knowledge back when later sessions keep failing with it", async () => {
    const kb = await tempKb();
    const { source, provider } = await setup(["2026-11-03", "2026-11-05", "2026-11-06"]);
    await learn(kb, { sources: [source], provider, includeActive: true, now: NOW });
    const id = "procedure-run-the-etl-tests-through-uv";
    for (const session of ["later-1", "later-2"]) {
      await kb.ledger.append({
        t: "session_use",
        at: NOW.toISOString(),
        id,
        session,
        source: "agent",
        followedBy: "failure",
        version: 1,
      });
    }
    const report = await maintain(kb, { now: NOW });
    expect(report.demoted).toEqual([id]);
    expect((await kb.get(id))!).toMatchObject({ trust: "observed", status: "candidate" });
  });

  it("runs like a background job with --auto: waits for enough time and sessions", async () => {
    const kb = await tempKb();
    const { source, provider } = await setup(["2026-11-03", "2026-11-05", "2026-11-06"]);
    const base = { sources: [source], provider, includeActive: true, now: NOW };
    const waiting = await learn(kb, { ...base, auto: { minHours: 24, minSessions: 5 } });
    expect(waiting.skippedRun).toMatch(/1 new session\(s\) waiting/); // one file holds the three sessions
    expect(await kb.cards()).toEqual([]);

    const ran = await learn(kb, { ...base, auto: { minHours: 24, minSessions: 1 } });
    expect(ran.skippedRun).toBeUndefined();
    expect(ran.sessionsProcessed).toBe(3);

    const tooSoon = await learn(kb, { ...base, auto: { minHours: 24, minSessions: 1 } });
    expect(tooSoon.skippedRun).toMatch(/last run 0\.0h ago/);
  });

  it("never runs twice at the same time, and recovers from a stale lock", async () => {
    const kb = await tempKb();
    const { source, provider } = await setup(["2026-11-03"]);
    const base = { sources: [source], provider, includeActive: true, now: NOW };
    const release = await kb.lock(NOW);
    expect(release).toBeDefined();
    expect((await learn(kb, base)).skippedRun).toMatch(/in progress/);
    await release!();
    expect((await learn(kb, base)).sessionsProcessed).toBe(1);

    await writeFile(
      join(kb.dir, ".tacitly", "learn.lock"),
      JSON.stringify({ pid: 1, at: "2026-11-01T00:00:00Z" }),
      "utf8",
    );
    const after = await learn(kb, { ...base, reprocess: true });
    expect(after.skippedRun).toBeUndefined();
  });
});
