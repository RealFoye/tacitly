# Changelog

## Unreleased

Learning without clicks.

- New trust level `validated`: knowledge that recurred in independent sessions on different days
  and whose paths worked, or that kept helping later sessions, is validated automatically.
  Personal knowledge bases serve it (flagged `needsVerification`); teams see it first in review.
- Path outcomes judged without a person: the person's reaction if any, otherwise whether the
  last tool call succeeded ("silent success"). Recorded on every piece of evidence.
- The model links restated knowledge to existing cards by id, so repetitions add up even when
  the wording differs.
- Machine validation is taken back when uses keep failing; one-off candidates expire.
- `learn --auto` (gated by time and new sessions, with a lock) and `--quiet` for hooks;
  every `learn` ends with `maintain`.
- Extraction writes absolute dates instead of relative ones.

## 0.1.0

First public version.

- Knowledge cards as Markdown with frontmatter: six kinds, trust levels, lifecycle, versions.
- Learning from Claude Code transcripts, Codex rollouts and an open episode format.
- Deterministic signals in English and Chinese; evidence-verified model extraction (Claude via the
  Anthropic SDK, any CLI model, or recorded replays); rules-only mode.
- Redaction of secrets and personal data before model calls, card writes and promotion.
- Personal and team knowledge bases; promotion with independent confirmations.
- MCP server (search, get, report outcome, propose), Agent Skills export, AGENTS.md block.
- `maintain` (review dates, outcomes, duplicates) and `stats`.
