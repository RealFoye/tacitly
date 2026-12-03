# Integrations

## Reading sessions

### Claude Code

Sessions are read from `~/.claude/projects/<project>/<session>.jsonl` (configurable in
`tacitly.json` under `sources["claude-code"].dir`). Sub-agent transcripts are skipped. Harness
content — system reminders, command echoes, task notifications, pasted content — is not treated
as the person's words.

```bash
tacitly learn --source claude-code --project my-app --since 7d
```

### Codex

Rollouts are read from `~/.codex/sessions/**.jsonl`. Injected `AGENTS.md` instructions,
environment context and IDE context are removed; only the actual request is kept. Tool success
is inferred from exit codes when present.

```bash
tacitly learn --source codex --since 7d
```

### Anything else

Write [episode files](episode-format.md) and use `--source jsonl --path <file|dir>`.

### Learning automatically

`tacitly learn --auto --quiet` does nothing unless 24 hours passed since the last run and at
least 5 new sessions are waiting (both configurable under `auto` in `tacitly.json`), and a lock
prevents overlapping runs. That makes it safe to fire after every session.

Claude Code — add a `SessionEnd` hook in `~/.claude/settings.json`. It runs in the background so
closing a session is never slowed down:

```json
{
  "hooks": {
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "nohup npx -y tacitly learn --auto --quiet >> ~/.tacitly/learn.log 2>&1 &"
          }
        ]
      }
    ]
  }
}
```

Anywhere else — a scheduled job works the same way:

```cron
# every evening at 19:00
0 19 * * *  tacitly learn --auto --quiet >> ~/.tacitly/learn.log 2>&1
```

Sessions modified within the last `idleMinutes` (default 30) are skipped as possibly still
running, and processed sessions are remembered, so frequent runs are cheap. Each run ends with
`maintain`, which validates knowledge that kept recurring and working, takes back knowledge that
kept failing, and retires one-off candidates (see
[Learning without clicks](concepts.md#learning-without-clicks)).

## Giving knowledge back

### MCP (on demand)

Claude Code:

```bash
claude mcp add --scope user tacitly -- npx -y tacitly serve
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.tacitly]
command = "npx"
args = ["-y", "tacitly", "serve"]
```

Cursor and other clients that use an `mcpServers` JSON file:

```json
{
  "mcpServers": {
    "tacitly": { "command": "npx", "args": ["-y", "tacitly", "serve"] }
  }
}
```

Add `--kb <dir>` (repeatable) to serve specific knowledge bases, `--read-only` to hide
`propose_knowledge`, and `--project <name>` to override the project used for ranking (defaults to
the directory the client starts the server in).

Tools:

| Tool                | Purpose                                                  |
| ------------------- | -------------------------------------------------------- |
| `search_knowledge`  | ranked summaries for a query; returns a `retrievalId`    |
| `get_knowledge`     | the full card                                            |
| `report_outcome`    | `helped`, `not_applicable` or `wrong` after using a card |
| `propose_knowledge` | suggest a new card; it waits in the inbox for a person   |

### Agent Skills

```bash
tacitly export skills --out ~/.claude/skills      # personal, all projects (Claude Code)
tacitly export skills --out .claude/skills        # one project, committed with the code
```

Each active procedure (at or above `--min-trust`) becomes `<name>/SKILL.md` with a `name` and
`description` that follow the Agent Skills format, plus related pitfalls. Generated folders are
marked `generated-by: tacitly`; only those are ever overwritten or removed. Point `--out` at
whatever directory your agent tool loads skills from.

### AGENTS.md / CLAUDE.md

```bash
tacitly export agents-md --file AGENTS.md --max-chars 3000
tacitly export agents-md --file CLAUDE.md --project my-app
```

Writes preferences, pitfalls, terms and "ask first" clarifications between
`<!-- tacitly:begin -->` and `<!-- tacitly:end -->`, ranked by trust, confirmations and
outcomes, within the character budget. The rest of the file is never touched.

## Models used for learning

| Provider              | Configure                               | Notes                                                                                                             |
| --------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `anthropic` (default) | `ANTHROPIC_API_KEY` or `ant auth login` | structured outputs, prompt caching, refusal fallbacks; model and effort in `tacitly.json` or `--model`/`--effort` |
| `command`             | `--command "<cli>"`                     | any CLI that reads a prompt on stdin and prints JSON, e.g. a local model runner                                   |
| `replay`              | `--replay <file>`                       | recorded outputs for tests and demos                                                                              |
| `none` / `--no-llm`   |                                         | rules only: explicit memories                                                                                     |

`--dry-run` still calls the model (to show what would be learned) but writes nothing. Combine it
with `--no-llm` for a free preview of which sessions would be read.
