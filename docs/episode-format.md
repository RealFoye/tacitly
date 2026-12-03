# Episode format

An episode is one working session. Any system that runs agents — a chat product, a
server-side agent platform, an internal bot — can feed tacitly by writing episodes as JSON
Lines (one episode per line) or as a `.json` file containing one episode or an array.

```bash
tacitly learn --source jsonl --path ./exports/          # a file or a directory
```

## Schema

```jsonc
{
  "id": "sess-2026-11-03-0042", // required, unique per source
  "source": "analytics-bot", // default "jsonl"; used for de-duplication
  "project": "sales-dw", // optional: groups knowledge by project or domain
  "user": "alice", // optional: who worked in the session (confirmations are attributed to them)
  "title": "Weekly sales by region", // optional
  "startedAt": "2026-11-03T02:00:00Z", // optional, ISO 8601
  "endedAt": "2026-11-03T02:03:00Z", // optional, ISO 8601
  "turns": [
    { "role": "user", "text": "What were East China sales last week?" },
    {
      "role": "assistant",
      "text": "Region lives on dim_store, joining it.",
      "tools": [
        {
          "name": "run_sql", // required
          "input": "SELECT ...", // a short description or the command/query
          "status": "ok", // ok | error | unknown
          "output": "1 row" // optional; only shown to the model for errors
        }
      ],
      "feedback": [{ "rating": "up", "by": "alice", "note": "correct" }]
    }
  ]
}
```

Rules:

- `turns` are in order. Consecutive turns may have the same role.
- Put only what the person typed in user turns. Strip system prompts, injected context and
  pasted documents before exporting.
- `feedback` can be attached to any turn. `up` is a confirmation signal: knowledge whose
  evidence precedes it becomes `confirmed`, attributed to `by` (or the episode `user`). `down`
  is passed to the model as a hint.
- Do not include result values you would not want in knowledge (customer data, figures). They are
  not needed: tacitly learns _how_ something was done.
- Re-exporting the same episode is safe: episodes are re-processed only when their content changes.

## Mapping from common sources

| Source                                        | Map to                                                 |
| --------------------------------------------- | ------------------------------------------------------ |
| Chat message with thumbs up/down              | a turn with `feedback`                                 |
| Human-in-the-loop question and answer         | an assistant turn asking, then a user turn answering   |
| Tool call / span                              | an entry in `tools` with `status` from the span status |
| Reviewer annotation ("correct" / "incorrect") | `feedback` with `by` = reviewer                        |
