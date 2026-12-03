# Concepts

tacitly is built around a small set of rules. They come from running knowledge extraction on
real agent sessions, where the failure modes are predictable: models invent "lessons", one
person's habit becomes everyone's rule, stale numbers get copied as facts, and nobody can tell
whether stored knowledge is used at all.

## Cards

A card is one piece of knowledge, stored as Markdown with YAML frontmatter. It has:

- a **kind** — `procedure`, `pitfall`, `preference`, `term`, `clarification` or `example`;
- a **title**, a one-sentence **summary** and an optional **when** (the situation it applies to);
- a **body** with the actual content;
- **evidence** — where it came from, with short redacted quotes;
- **confirmations** — who vouched for which version, and how;
- **trust**, **status**, **version** and a content **fingerprint**;
- a **scope** (`personal`, `team`, `org`) and an optional **project**.

Cards are deliberately small. A card that needs more than a screen is usually two cards.

## Trust

| Level       | Meaning                                         | How it is reached                                                                          |
| ----------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `observed`  | Extracted from real work; nobody vouched for it | default for extracted items                                                                |
| `confirmed` | A person said it worked                         | approval in the session after the evidence, a thumbs-up, `tacitly confirm`, or a promotion |
| `reviewed`  | A person read the card text and accepted it     | `tacitly accept`, review, or an edit marked as reviewed                                    |
| `rejected`  | A person said it is wrong                       | `tacitly reject`                                                                           |

Two details matter:

1. **Trust is bound to content.** Each card has a fingerprint of its wording. If the wording
   changes, the version increments and trust drops back to `observed` — unless the person
   making the change marks it reviewed. A thumbs-up on an old version never upgrades a new one.
2. **Claims are checked.** The model can say an item was confirmed by the user, but tacitly only
   believes it if a confirmation signal (an approval or positive feedback) actually appears in
   the transcript at or after the evidence.

## Status

| Status      | Served to agents?                | Notes                                                           |
| ----------- | -------------------------------- | --------------------------------------------------------------- |
| `candidate` | no                               | in `inbox/`; below the knowledge base's activation level        |
| `active`    | yes                              |                                                                 |
| `stale`     | yes, flagged `needsVerification` | past its review date, or reported wrong more often than helpful |
| `retired`   | no                               | rejected or retired; kept so the same idea is not learned again |

Each knowledge base sets `policy.activateAt`: `confirmed` for personal knowledge bases (your own
approval is enough), `reviewed` for team knowledge bases (a reviewer must read it).

## Evidence

Every extracted item must cite at least one quote that appears verbatim (ignoring whitespace,
case and punctuation) in the turn it points to. Items without verifiable evidence are dropped
and counted in the `learn` report. This one check removes most hallucinated "lessons".

## Personal, team, promotion

Knowledge starts personal. A personal card that a person confirmed can be **promoted** to a team
knowledge base:

- text is redacted again with stricter rules (emails, phones, IPs, home paths always removed);
- personal evidence (session ids, quotes) stays behind; the team copy only records the promotion;
- if the team already has the same knowledge, the promotion adds a **confirmation** instead of a
  duplicate — so a reviewer sees "confirmed by 4 people" rather than four similar cards;
- if the team rejected the same idea, promotion is blocked.

## Merging and suppression

New candidates are compared with existing cards of the same kind. A close match adds an
**observation** (and a confirmation, if the new session confirmed it) to the existing card
without touching its wording. A close match with a **rejected** card suppresses the candidate.
Lower-similarity pairs are reported by `tacitly maintain` as possible duplicates for a person to
merge.

## Retrieval, outcomes and freshness

Agents pull knowledge through MCP (`search_knowledge`, `get_knowledge`). Each search returns a
retrieval id; after using a card, the agent calls `report_outcome` with `helped`,
`not_applicable` or `wrong`. tacitly also notices, when it later reads the session, whether the
person approved or corrected the work after a lookup (reported separately, because it is
correlational).

- A `helped` outcome renews the card's review date.
- When `wrong` outcomes reach `policy.staleAfterWrong` and outnumber `helped`, the card turns
  `stale` so a person looks at it. Agents can flag a card; only people can reject one.
- When the review date passes, the card turns `stale` until it is confirmed again.

Ranking blends BM25 relevance (with CJK bigrams) with trust, freshness, reported outcomes and a
small boost for cards from the current project.

## Things tacitly will not store

- Secrets and personal data (redacted; teams can add their own patterns).
- One-off values: query results, counts, prices, timestamps, IDs. Procedures describe how to get
  a value, never the value itself.
- Pasted content. It is not the person's own words and often contains logs or credentials.
