# Team mode

A team knowledge base is a git repository with `"scope": "team"` in `tacitly.json`. The only
differences from a personal one are the defaults:

| Policy                      | Personal    | Team       |
| --------------------------- | ----------- | ---------- |
| `activateAt`                | `validated` | `reviewed` |
| `reviewEveryDays`           | 120         | 180        |
| `minConfirmationsToPromote` | 1           | 2          |
| `candidateTtlDays`          | 60          | 90         |

## Set up

```bash
mkdir team-knowledge && cd team-knowledge && git init
tacitly init . --team --name platform-team
printf "/cards/ @your-org/knowledge-reviewers\n" > CODEOWNERS
git add . && git commit -m "Create the team knowledge base"
```

Turn on branch protection with required code-owner review. From then on, no knowledge reaches
your team's agents without a reviewer.

## Two ways knowledge gets in

**1. People promote what worked for them.**

```bash
tacitly maintain                          # lists personal cards ready to share
tacitly promote procedure-release-the-cli --to ~/work/team-knowledge
cd ~/work/team-knowledge && git switch -c knowledge/release-the-cli
git add . && git commit -m "Promote: release the CLI" && git push   # open a pull request
```

The promoted card lands in `inbox/` with your confirmation. If a teammate already promoted the
same knowledge, your promotion is added as another confirmation instead of a duplicate, so the
reviewer sees how many people found it useful.

**2. Systems feed sessions directly.** Chat products and server-side agents can export
[episodes](episode-format.md) with per-user feedback and run, for example nightly:

```bash
tacitly learn --kb ~/work/team-knowledge --source jsonl --path /exports/agent-sessions/ --since 2d
```

Thumbs-up from different users count as independent confirmations.

## Review

```bash
tacitly inbox --kb .          # what is waiting
tacitly review --kb .         # accept / reject / edit / confirm, one by one
```

The queue starts with machine-validated cards — knowledge that already recurred across sessions
and worked — so reviewers spend their time where the evidence is strongest. In a team knowledge
base machine validation never activates a card on its own; set `policy.activateAt` to
`"validated"` only if you want that.

Or review the pull request directly: each card is a small Markdown file. Accepting moves the file
from `inbox/` to `cards/` and sets `trust: reviewed`; rejecting moves it to `rejected/`, which
prevents the same idea from being learned again.

Editing wording during review is fine — run `tacitly edit <id> --reviewed` so the new text is
recorded as reviewed by you.

## Serve

Everyone serves their personal knowledge and the team's together:

```bash
claude mcp add --scope user tacitly -- npx -y tacitly serve \
  --kb ~/.tacitly/kb --kb ~/work/team-knowledge
```

Agents see one ranked list. Each result says which knowledge base it came from and how much it
is trusted.

## Keeping it healthy

Run `tacitly maintain --kb .` on a schedule (or in CI) to:

- mark cards past their review date as stale;
- flag cards that agents reported wrong more often than helpful;
- list likely duplicates to merge.

`tacitly stats --kb .` shows what was learned, what agents retrieve, and what helps. Usage data
lives in each machine's local ledger (`.tacitly/`, not in git); aggregate it centrally if you
need team-wide numbers.
