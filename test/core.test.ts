import { describe, expect, it } from "vitest";
import { CardFormatError, fingerprintOf, parseCard, serializeCard } from "../src/core/card.js";
import {
  applyOutcomes,
  changeContent,
  computeStatus,
  confirm,
  currentConfirmers,
  observeAgain,
  DEFAULT_PERSONAL_POLICY as P,
  readyToPromote,
  refresh,
  review,
  DEFAULT_TEAM_POLICY as T,
} from "../src/core/lifecycle.js";
import { search } from "../src/core/search.js";
import { similarity, slugify, tokenize } from "../src/core/text.js";
import { card, NOW } from "./helpers.js";

describe("text", () => {
  it("tokenizes Latin words and CJK bigrams", () => {
    expect(tokenize("Deploy the API")).toEqual(["deploy", "api"]);
    expect(tokenize("销售额")).toEqual(["销售", "售额"]);
  });

  it("measures similarity across paraphrases", () => {
    expect(
      similarity("Publish a scoped npm package", "publish scoped npm packages"),
    ).toBeGreaterThan(0.4);
    expect(similarity("deploy", "销售额")).toBe(0);
  });

  it("slugifies and falls back to empty for non-Latin text", () => {
    expect(slugify("Publish a Scoped npm Package!")).toBe("publish-a-scoped-npm-package");
    expect(slugify("华东区")).toBe("");
  });
});

describe("card files", () => {
  it("round-trips through Markdown with frontmatter", () => {
    const c = card({ when: "before a demo", tags: ["deploy", "preview"] });
    const parsed = parseCard(serializeCard(c));
    expect(parsed).toEqual(c);
  });

  it("keeps the fingerprint stable under whitespace changes only", () => {
    const c = card();
    expect(fingerprintOf({ ...c, body: `  ${c.body}\n\n` })).toBe(c.fingerprint);
    expect(fingerprintOf({ ...c, body: `${c.body} --force` })).not.toBe(c.fingerprint);
  });

  it("reports malformed files clearly", () => {
    expect(() => parseCard("no frontmatter", "x.md")).toThrow(CardFormatError);
    expect(() => parseCard("---\nid: a\nkind: nonsense\ntitle: t\n---\nbody", "x.md")).toThrow(
      /kind/,
    );
  });
});

describe("lifecycle", () => {
  it("keeps observed cards in the inbox under the personal policy", () => {
    expect(card({ trust: "observed" }).status).toBe("candidate");
    expect(computeStatus(card({ trust: "confirmed" }), P, NOW)).toBe("active");
  });

  it("requires review under the team policy", () => {
    const c = card({ trust: "confirmed" }, T);
    expect(c.status).toBe("candidate");
    expect(review(c, "accept", "rev", T, NOW).status).toBe("active");
  });

  it("activates on confirmation and records who confirmed", () => {
    const c = confirm(card(), { by: "alice", at: NOW.toISOString(), via: "session" }, P, NOW);
    expect(c.trust).toBe("confirmed");
    expect(c.status).toBe("active");
    expect(c.reviewBy).toBeDefined();
    expect(currentConfirmers(c)).toEqual(["alice"]);
  });

  it("counts each person once per version", () => {
    let c = card();
    for (let i = 0; i < 3; i++)
      c = confirm(c, { by: "alice", at: NOW.toISOString(), via: "cli" }, P, NOW);
    c = confirm(c, { by: "bob", at: NOW.toISOString(), via: "cli" }, P, NOW);
    expect(currentConfirmers(c)).toEqual(["alice", "bob"]);
  });

  it("ignores confirmations for an older version", () => {
    const v2 = changeContent(card(), { body: "1. `./deploy.sh --preview --fast`" }, P, NOW);
    expect(v2.version).toBe(2);
    const late = confirm(
      v2,
      { by: "alice", at: NOW.toISOString(), via: "feedback", version: 1 },
      P,
      NOW,
    );
    expect(late).toBe(v2);
  });

  it("resets trust when the wording changes, unless a reviewer makes the change", () => {
    const reviewed = review(card(), "accept", "rev", P, NOW);
    const edited = changeContent(reviewed, { summary: "Different advice." }, P, NOW);
    expect(edited.trust).toBe("observed");
    expect(edited.status).toBe("candidate");
    const byReviewer = changeContent(reviewed, { summary: "Different advice." }, P, NOW, {
      reviewedBy: "rev",
    });
    expect(byReviewer.trust).toBe("reviewed");
    expect(byReviewer.status).toBe("active");
  });

  it("does not bump the version for no-op edits", () => {
    const c = card();
    expect(changeContent(c, { body: `${c.body}\n` }, P, NOW)).toBe(c);
  });

  it("rejects permanently", () => {
    const r = review(card(), "reject", "rev", P, NOW);
    expect(r.trust).toBe("rejected");
    expect(r.status).toBe("retired");
    expect(confirm(r, { by: "x", at: NOW.toISOString(), via: "cli" }, P, NOW)).toBe(r);
  });

  it("turns stale after the review date, and a confirmation renews it", () => {
    const active = confirm(card(), { by: "a", at: NOW.toISOString(), via: "cli" }, P, NOW);
    const later = new Date(NOW.getTime() + (P.reviewEveryDays + 1) * 86_400_000);
    const stale = refresh(active, P, later);
    expect(stale.status).toBe("stale");
    const renewed = confirm(stale, { by: "b", at: later.toISOString(), via: "cli" }, P, later);
    expect(renewed.status).toBe("active");
    expect(renewed.reviewBy! > active.reviewBy!).toBe(true);
  });

  it("lets agent-reported failures flag a card but never reject it", () => {
    const active = confirm(card(), { by: "a", at: NOW.toISOString(), via: "cli" }, P, NOW);
    const flagged = applyOutcomes(active, { helped: 0, wrong: 2, notApplicable: 0 }, P, NOW);
    expect(flagged.status).toBe("stale");
    expect(flagged.trust).toBe("confirmed");
    expect(applyOutcomes(active, { helped: 3, wrong: 2, notApplicable: 0 }, P, NOW).status).toBe(
      "active",
    );
  });

  it("adds observations from new sessions only", () => {
    const ev = { source: "s", session: "1", at: NOW.toISOString(), signal: "success" as const };
    const once = observeAgain(card({ evidence: [ev] }), ev, P, NOW);
    expect(once.observations).toBe(1);
    const twice = observeAgain(once, { ...ev, session: "2" }, P, NOW);
    expect(twice.observations).toBe(2);
  });

  it("suggests promotion once enough people confirmed", () => {
    const one = confirm(card(), { by: "a", at: NOW.toISOString(), via: "cli" }, P, NOW);
    expect(readyToPromote(one, P)).toBe(true);
    expect(readyToPromote(one, { ...P, minConfirmationsToPromote: 2 })).toBe(false);
  });
});

describe("search", () => {
  const deploy = confirm(
    card({ id: "procedure-deploy" }),
    { by: "a", at: NOW.toISOString(), via: "cli" },
    P,
    NOW,
  );
  const sales = review(
    card({
      id: "pitfall-region",
      kind: "pitfall",
      title: "按区域统计销售额要关联门店维表",
      summary: "sales_orders 没有 region 字段。",
      body: "JOIN dim_store",
      tags: ["sql"],
    }),
    "accept",
    "r",
    P,
    NOW,
  );
  const candidate = card({ id: "procedure-candidate", title: "Deploy to production" });

  it("finds by meaning-bearing words, including Chinese", () => {
    expect(search([deploy, sales], "how do I deploy a preview", { now: NOW })[0]?.card.id).toBe(
      "procedure-deploy",
    );
    expect(search([deploy, sales], "华东区销售额", { now: NOW })[0]?.card.id).toBe(
      "pitfall-region",
    );
  });

  it("never returns candidates unless asked", () => {
    expect(search([candidate], "deploy production", { now: NOW })).toEqual([]);
    expect(
      search([candidate], "deploy production", { now: NOW, includeCandidates: true }),
    ).toHaveLength(1);
  });

  it("flags cards that need verification", () => {
    const hit = search([deploy], "deploy preview", { now: NOW })[0]!;
    expect(hit.needsVerification).toBe(false);
    const stale = search([{ ...deploy, status: "stale" as const }], "deploy preview", {
      now: NOW,
    })[0]!;
    expect(stale.needsVerification).toBe(true);
  });

  it("ranks reviewed knowledge above unverified knowledge of equal relevance", () => {
    const a = { ...deploy, id: "a", trust: "confirmed" as const };
    const b = { ...deploy, id: "b", trust: "reviewed" as const };
    expect(search([a, b], "deploy preview", { now: NOW }).map((h) => h.card.id)).toEqual([
      "b",
      "a",
    ]);
  });

  it("filters by kind", () => {
    expect(
      search([deploy, sales], "deploy 销售额", { now: NOW, kinds: ["pitfall"] }).map(
        (h) => h.card.id,
      ),
    ).toEqual(["pitfall-region"]);
  });
});
