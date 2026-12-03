# Contributing

Thanks for helping. tacitly is small on purpose; the best contributions make it more
trustworthy, not bigger.

## Development

```bash
npm install
npm run build        # compile to dist/
npm test             # vitest
npm run lint         # biome
npm run typecheck
```

Run the CLI from source after building: `node dist/cli/index.js <command>`.

## Ground rules

- **Never commit real data.** Test fixtures and examples are synthetic. Do not add real
  transcripts, card files, ledgers or logs, even "anonymised" ones.
- **Tests never touch the real home directory.** Use the helpers in `test/helpers.ts`
  (temporary knowledge bases, fixture sources).
- **Lifecycle rules are the core.** Changes to `src/core/lifecycle.ts` need tests that show the
  rule, including the case it must _not_ apply to.
- **Precision over recall.** A missed lesson costs little; a wrong one costs trust. Signal
  patterns and extraction prompts should prefer saying nothing.
- **No new runtime dependency without a reason** stated in the pull request.

## Good first contributions

- A new source adapter (implement `SourceAdapter`, add a synthetic fixture and tests).
- Signal patterns for another language (`src/signals/detect.ts`), with test cases.
- Redaction patterns for more credential formats (`src/core/redact.ts`), with fake examples.
- Docs: integration guides for more agent tools.

## Commit messages

Short imperative subject (`Add Gemini CLI adapter`), body explaining why when it is not obvious.
