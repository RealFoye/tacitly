# Architecture

```mermaid
flowchart LR
  subgraph Sources
    CC[Claude Code transcripts]
    CX[Codex rollouts]
    EP[Episode files<br/>server-side agents, chat apps]
  end
  subgraph Learn
    AD[Adapters<br/>normalise to episodes] --> SG[Signals<br/>approvals, corrections,<br/>memories, recoveries]
    SG --> RU[Rules<br/>explicit memories]
    SG --> LM[Model extraction<br/>must quote evidence]
    LM --> VE[Verify evidence<br/>check claimed confirmations]
    RU --> RD[Redact]
    VE --> RD
    RD --> MG[Merge / create / suppress]
  end
  subgraph KB[Knowledge base: a git repo]
    IN[inbox/] -->|review| CA[cards/]
    IN -->|reject| RJ[rejected/]
    LG[(.tacitly/events.jsonl<br/>ledger, not in git)]
  end
  subgraph Use
    MCP[MCP server]
    SK[Agent Skills]
    AM[AGENTS.md block]
  end
  CC & CX & EP --> AD
  MG --> IN
  CA --> MCP & SK & AM
  MCP -->|retrievals, outcomes| LG
  LG -->|maintain| CA
```

## Modules

| Path                                 | Responsibility                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| `src/core/types.ts`                  | vocabulary: kinds, trust levels, statuses, policy                              |
| `src/core/card.ts`                   | Markdown + frontmatter parsing, fingerprints, ids                              |
| `src/core/lifecycle.ts`              | the rules: confirm, review, change content, outcomes, expiry (pure functions)  |
| `src/core/kb.ts`                     | a knowledge base on disk: config, load, save, state                            |
| `src/core/ledger.ts`                 | append-only usage log and per-card usage                                       |
| `src/core/search.ts`                 | BM25 with CJK bigrams plus trust/freshness/outcome re-ranking                  |
| `src/core/redact.ts`                 | secret and personal-data redaction                                             |
| `src/core/maintain.ts`, `promote.ts` | upkeep and sharing                                                             |
| `src/ingest/*`                       | adapters (Claude Code, Codex, episode files) and transcript rendering          |
| `src/signals/detect.ts`              | deterministic signals (English and Chinese)                                    |
| `src/distill/*`                      | prompt, providers, evidence verification, rules, merging, the `learn` pipeline |
| `src/publish/*`                      | Agent Skills and AGENTS.md exporters                                           |
| `src/mcp/server.ts`                  | MCP tools: search, get, report outcome, propose                                |
| `src/cli/*`                          | command-line interface                                                         |

## Design decisions

**Why files and git instead of a database?** Knowledge changes need review, history and
rollback — exactly what git and pull requests already provide, with permissions teams already
manage. Usage data is high-volume and personal, so it lives in a local ledger outside git.

**Why BM25 and not embeddings?** It works offline, is deterministic, needs no extra service,
and handles CJK with bigrams. Knowledge bases are small (hundreds to a few thousand cards), where
lexical search over short, well-titled cards does well. Embeddings are on the roadmap as an
optional add-on.

**Why one model call per session?** Sessions are the natural unit of evidence, and a single
structured-output call keeps cost predictable (`--limit` caps sessions per run). The system
prompt is identical across calls so providers can cache it.

**Why pull over push?** Injecting all knowledge into every prompt wastes context and quietly
steers answers with stale data. Agents decide when knowledge may help; the AGENTS.md block is
kept deliberately small for the few rules that should always apply.

## Extending

- **New source:** implement `SourceAdapter` (`list` + `load`) returning `Episode`s — or simply
  write episode files (see [episode-format.md](episode-format.md)).
- **New model provider:** implement `ExtractionProvider` (`extract(request) → Extraction`),
  or use the `command` provider with any CLI.
- **Library use:** everything is exported from the package entry point, e.g. to run `learn` on a
  schedule inside your own service.
