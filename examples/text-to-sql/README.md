# Example: a data-analytics assistant team

Three synthetic sessions from an internal "ask the data warehouse" assistant (the kind of
text-to-SQL bot many teams run). Three different people use it; two of them hit the same problem.
Everything here is made up: tables, people, numbers.

| Session   | Who   | What happens                                                                                                                                                                                        |
| --------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql-001` | alice | The assistant filters `sales_orders` by `region`, gets _column does not exist_, recovers by joining `dim_store`. Alice gives a thumbs-up.                                                           |
| `sql-002` | bob   | Asks for GMV; the assistant asks which definition; Bob says _"以后 GMV 一律按扣除退款后的净额口径"_ ("from now on, GMV always means net of refunds"). The SQL comment contains a database password. |
| `sql-003` | carol | Asks the same regional question; the assistant looks up the existing pitfall, gets it right, Carol gives a thumbs-up.                                                                               |

`replay.json` holds what a model returned for each session, so the example runs offline and
deterministically. One recorded item is deliberately fabricated (its quote is not in the
session) to show it being rejected by the evidence check.

## Run it

From the repository root, after `npm install && npm run build`:

```bash
alias tacitly="node $PWD/dist/cli/index.js"
tacitly init /tmp/sales-kb --team --name sales-team

tacitly learn --kb /tmp/sales-kb --source jsonl --path examples/text-to-sql/episodes.jsonl \
  --provider replay --replay examples/text-to-sql/replay.json --since all --include-active
```

```text
3 session(s) processed · 0 unchanged · 0 still active · 0 trivial
4 new candidate(s) · 1 seen again · 3 newly confirmed · 0 matched rejected ideas
1 extracted item(s) dropped (no verifiable evidence or empty).
1 sensitive value(s) redacted.
```

What to notice:

- **The fabricated item was dropped**, because its quote does not appear in the session.
- **The password was redacted** before the transcript reached the "model".
- **The regional pitfall was learned once and seen twice**, and is confirmed by two different
  people (alice and carol) — but it is still a _candidate_, because team knowledge needs review.
- **Bob's instruction became a preference without any model**: explicit "from now on" statements
  are learned by rules.
- **Carol's session looked the pitfall up and ended with approval**; `tacitly stats` reports that
  as a use followed by confirmation.

Review and use it:

```bash
tacitly inbox  --kb /tmp/sales-kb
tacitly show pitfall-sales-orders-region-dim-store --kb /tmp/sales-kb
tacitly accept pitfall-sales-orders-region-dim-store --kb /tmp/sales-kb
tacitly review --kb /tmp/sales-kb                    # the rest, interactively
tacitly search 华东区上周销售额 --kb /tmp/sales-kb
tacitly export agents-md --dry-run --kb /tmp/sales-kb
tacitly export skills --out /tmp/sales-skills --kb /tmp/sales-kb
```

## Adapting it to your assistant

Export your sessions in the [episode format](../../docs/episode-format.md): user and assistant
turns, SQL tool calls with `status`, and thumbs-up/down as `feedback` with the user's name. Then
replace `--provider replay ...` with a real model (the default is Claude; see
[integrations](../../docs/integrations.md#models-used-for-learning)).
