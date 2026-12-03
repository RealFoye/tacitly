# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[security advisories](https://github.com/RealFoye/tacitly/security/advisories/new) rather than
in a public issue. Include a description, steps to reproduce with synthetic data, and the
impact you expect.

You can expect an acknowledgement within a week. Fixes are released as patch versions and noted
in the changelog.

## In scope

- Secrets or personal data surviving redaction in cards, prompts or promoted cards.
- Ways for transcript content to activate, review or reject knowledge without a person.
- Path traversal or file writes outside the knowledge base or the chosen export directory.
- The MCP server exposing candidates, rejected cards, or data from another knowledge base.

See [docs/security.md](docs/security.md) for the threat model.
