<div align="center">

# tacitly

**Your agents keep re-learning the same lessons. tacitly makes them stick.**

It reads your agents' work sessions, distills what actually worked into small knowledge cards
— with evidence, trust levels and review — and gives that knowledge back to every agent as
[Agent Skills](https://agentskills.io), an `AGENTS.md` block, and an MCP server.

[Quick start](#quick-start) · [How it works](#how-it-works) · [Teams](docs/team-mode.md) · [Concepts](docs/concepts.md) · [中文](README.zh-CN.md)

</div>

---

Every day, people and agents rediscover the same things: the deploy flag that is easy to forget,
the table that has no `region` column, the metric that means two different things, the test
command that only works through `uv run`. The knowledge exists — inside chat transcripts nobody
reads again.

Tools already store agent knowledge. **Agent Skills** package it. **Memory layers** remember
facts about a user. **Self-improving agents** rewrite their own playbooks. What is missing is the
part a team can trust: knowledge that is _backed by evidence_, _checked by a person_, _versioned
like code_, and _measured by whether it helped_. That is what tacitly does.

```text
  sessions ─▶ distill ─▶ inbox ─▶ review ─▶ cards (git) ─▶ Skills · AGENTS.md · MCP ─▶ agents
     ▲                                                                                  │
     └──────────────────────── outcomes: did it help? ◀──────────────────────────────────┘
```

## What makes it different

- **Evidence or it didn't happen.** Every card cites verbatim quotes from the session it came
  from. If a quote cannot be found in the transcript, the item is dropped. A model saying "the
  user confirmed this" is only believed when an approval actually appears in the transcript.
- **Learns without clicks.** People rarely press thumbs-up, so the machine keeps score too: did
  the path work (the person's reaction, or else whether the tools succeeded)? Did the same
  knowledge come back in other sessions, on other days? Did it help the sessions that used it?
  Knowledge that keeps recurring and keeps working is validated automatically; knowledge that
  keeps failing is taken back.
- **Trust is earned and bound to the words.** Cards move from `observed` → `validated` (the
  machine has evidence) → `confirmed` (a person said it worked) → `reviewed` (a person read the
  card). Edit the text and trust resets, unless the editor reviews it. Late feedback about old
  wording never blesses new wording.
- **Personal first, team by promotion.** Learn privately. Share a card with your team and it
  lands in the team's inbox; when several people independently promote the same knowledge, the
  confirmations add up for the reviewer. Nobody's one-off habit becomes team policy by accident.
- **Files, not a database.** Cards are Markdown in a git repository. Review is a pull request,
  rollback is `git revert`, audit is `git log`. No server to run.
- **Retrieved is not helped.** Agents pull knowledge on demand over MCP and report whether it
  helped. Cards that keep failing are flagged; cards that keep helping stay fresh.
- **Expiry means re-verify, not delete.** Past its review date a card is still served, marked
  as needing verification, until someone confirms it again.
- **Redaction before anything leaves.** API keys, tokens, passwords, connection strings, emails,
  phone numbers and home paths are removed before text reaches a model or a card, and again —
  stricter — before personal knowledge is shared.

## Quick start

Requires Node.js 22+.

```bash
npm install -g tacitly            # or use `npx tacitly ...`
tacitly init                      # creates ~/.tacitly/kb
```

Learning uses a model to read sessions. By default that is Claude via the Anthropic API
(`ANTHROPIC_API_KEY`, or a profile from `ant auth login`). Prefer another model? Use
`--provider command --command "<any CLI that reads a prompt on stdin>"`. No model at all?
`--no-llm` still learns everything you explicitly asked an agent to remember.

```bash
tacitly learn --since 14d         # reads Claude Code and Codex sessions from the last 14 days
tacitly review                    # optional: accept, reject, edit or confirm what was learned
```

Then let it run on its own: `tacitly learn --auto --quiet` only works when a day has passed and
enough new sessions are waiting, so you can call it after every session — for example from a
Claude Code `SessionEnd` hook ([how](docs/integrations.md#learning-automatically)).

Give it back to your agents:

```bash
# Claude Code: pull knowledge on demand, in every project
claude mcp add --scope user tacitly -- npx -y tacitly serve

# Procedures as Agent Skills (works with any tool that loads SKILL.md folders)
tacitly export skills --out ~/.claude/skills

# Preferences and pitfalls in your instructions file (only a managed block is touched)
tacitly export agents-md --file AGENTS.md
```

Try it without an API key or your own data — the [text-to-SQL example](examples/text-to-sql)
replays recorded model output over three synthetic analytics sessions:

```bash
git clone https://github.com/RealFoye/tacitly && cd tacitly && npm install && npm run build
node dist/cli/index.js init /tmp/demo-kb --team
node dist/cli/index.js learn --kb /tmp/demo-kb --source jsonl \
  --path examples/text-to-sql/episodes.jsonl \
  --provider replay --replay examples/text-to-sql/replay.json --since all --include-active
node dist/cli/index.js inbox --kb /tmp/demo-kb
```

## How it works

1. **Read sessions.** Adapters normalise [Claude Code](docs/integrations.md#claude-code)
   transcripts, [Codex](docs/integrations.md#codex) rollouts, or any agent that can write the
   open [episode format](docs/episode-format.md) (one JSON object per session, with optional
   thumbs-up/down feedback). Only the words a person typed count as human; injected reminders,
   instruction files, editor context and pasted logs are filtered out.
2. **Detect signals.** Cheap, deterministic cues in English and Chinese: approvals ("that works",
   "可以了"), corrections, explicit memories ("from now on…", "以后一律…"), tool failures that were
   recovered from, feedback, and lookups of existing knowledge.
3. **Distill.** Explicit memories become preference cards without any model. Everything else —
   procedures, pitfalls, terms, clarifications, examples — is extracted by a model that must
   quote its evidence. Items are verified against the transcript, redacted, then merged with
   what is already known (seen again → more evidence; matches a rejected idea → suppressed).
4. **Validate.** New cards wait in `inbox/`. A personal knowledge base activates them once the
   machine has evidence (recurring, working paths) or a person confirmed them; a team knowledge
   base requires a reviewer, with machine-validated cards first in the queue. `tacitly review`
   is a two-minute triage; in teams it is a pull request.
5. **Use.** Agents search and read cards through MCP, procedures become Agent Skills, and the
   highest-value preferences and pitfalls go into `AGENTS.md`.
6. **Measure.** Every lookup, read and reported outcome lands in a local ledger, and later
   sessions show whether work went well after a card was used. After every `learn`,
   `tacitly maintain` validates what keeps working, takes back what keeps failing, retires
   one-off candidates, applies review dates and finds duplicates. `tacitly stats` shows what was
   learned, what is used, and what helps.

### Knowledge cards

```markdown
---

id: pitfall-npm-publish-fails-with-402-for-scoped-packages
kind: pitfall
title: npm publish fails with 402 for scoped packages
summary: A 402 Payment Required error on publish means the scoped package was published as private.
when: npm publish returns 402
status: active
trust: reviewed
scope: personal
version: 1
observations: 3
confirmations:

- { by: alex, at: "2026-11-12T09:30:00Z", version: 1, via: review }
  evidence:
- { source: claude-code, session: 9b2f…, signal: failure_recovery, quote: "npm ERR! 402 Payment Required" }

---

Symptom: `npm ERR! 402 Payment Required`.
Cause: scoped packages default to private.
Fix: add `--access public`.
```

| Kind            | Holds                                  | Typical destination               |
| --------------- | -------------------------------------- | --------------------------------- |
| `procedure`     | the minimal steps that worked          | Agent Skill                       |
| `pitfall`       | symptom, cause, fix                    | AGENTS.md, skill "Known pitfalls" |
| `preference`    | a rule a person stated                 | AGENTS.md                         |
| `term`          | what a word or abbreviation means here | AGENTS.md, MCP                    |
| `clarification` | an ambiguity to ask about first        | AGENTS.md ("Ask first"), MCP      |
| `example`       | an accepted input/output pair          | MCP, evaluation sets              |

## For teams

Run `tacitly init --team` in a repository, protect `cards/` with CODEOWNERS, and you have a
reviewed knowledge base:

- people promote their confirmed personal cards (`tacitly promote <id> --to <team repo>`);
- server-side agents and chat products feed sessions directly via the episode format, with
  per-user feedback;
- reviewers accept, edit or reject in pull requests;
- every agent serves both: `tacitly serve --kb ~/.tacitly/kb --kb ~/work/team-knowledge`.

See [docs/team-mode.md](docs/team-mode.md).

## Where it fits

|                                                            | Focus                                          | tacitly's relationship                                                  |
| ---------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| Agent Skills                                               | a portable format for procedural knowledge     | tacitly _produces_ skills from real work and keeps them current         |
| Memory layers (Mem0, Letta, Zep/Graphiti, …)               | facts and context about a user or conversation | complementary; tacitly holds reviewed, shareable know-how               |
| Self-improving agents (skill learning, evolving playbooks) | an agent rewriting its own instructions        | tacitly adds human signals, evidence checks, review and rollback        |
| LLM wikis / "company brain"                                | organising documents and notes                 | tacitly learns from _doing_, and tracks whether it helped               |
| Background memory consolidation (e.g. "auto-dream")        | periodically merging an agent's notes          | same rhythm; tacitly also scores whether each piece of knowledge worked |

## Privacy

Everything is local files. Nothing is sent anywhere except the redacted transcript excerpt sent
to the model you configure during `learn` (use the `command` provider with a local model to keep
even that on your machine). Read [docs/security.md](docs/security.md) for the threat model,
including prompt injection and knowledge poisoning.

## Commands

```text
init [dir] [--team]       create a knowledge base           inbox / list / show / search
learn                     distill recent sessions           accept / reject / confirm / edit
review                    interactive triage                maintain / stats / doctor
promote <id> --to DIR     share with a team                 serve (MCP over stdio)
export skills|agents-md   publish to agents
```

Run `tacitly help <command>` for details. Everything the CLI does is also available as a
library (`import { learn, KnowledgeBase } from "tacitly"`).

## Roadmap

- More adapters: OpenTelemetry GenAI traces, Langfuse, Cursor, Gemini CLI.
- Embedding-based retrieval as an optional add-on (BM25 with CJK bigrams is the default).
- Suggested revisions: when new sessions contradict a card, propose an edit instead of a duplicate.
- Evaluation: replay `example` cards as regression tests for skills.
- A small web UI for reviewing the inbox.

Ideas and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE)
