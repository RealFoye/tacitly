/**
 * Library entry point. The CLI is a thin layer over these modules, so
 * everything it does can be embedded in your own service, for example to
 * learn from server-side agent traces on a schedule.
 */

export { CardFormatError, fingerprintOf, parseCard, serializeCard } from "./core/card.js";
export { defaultKbDir, type KbConfig, KbError, KnowledgeBase } from "./core/kb.js";
export { type CardUsage, Ledger, type LedgerEvent, type Outcome } from "./core/ledger.js";
export * from "./core/lifecycle.js";
export { type MaintainReport, maintain } from "./core/maintain.js";
export { type PromoteResult, promote } from "./core/promote.js";
export { createRedactor, type RedactionOptions, type Redactor, redact } from "./core/redact.js";
export { type ScoredCard, type SearchOptions, search } from "./core/search.js";
export { similarity, tokenize } from "./core/text.js";
export * from "./core/types.js";
export { type LearnOptions, type LearnReport, learn } from "./distill/learn.js";
export { SYSTEM_PROMPT } from "./distill/prompt.js";
export { AnthropicProvider } from "./distill/providers/anthropic.js";
export { CommandProvider } from "./distill/providers/command.js";
export { ReplayProvider } from "./distill/providers/replay.js";
export type { ExtractionProvider, ExtractionRequest } from "./distill/providers/types.js";
export { ProviderError } from "./distill/providers/types.js";
export { type ExtractedItem, type Extraction, ExtractionSchema } from "./distill/schema.js";
export { ClaudeCodeSource, parseClaudeCodeTranscript } from "./ingest/claude-code.js";
export { CodexSource, parseCodexRollout } from "./ingest/codex.js";
export * from "./ingest/episode.js";
export { JsonlSource, parseEpisodeLines } from "./ingest/jsonl.js";
export { renderEpisode } from "./ingest/render.js";
export { createServer, serveStdio } from "./mcp/server.js";
export { renderBlock, writeAgentsMd } from "./publish/agents-md.js";
export { exportSkills, renderSkill } from "./publish/skills.js";
export { detectSignals, type Signal } from "./signals/detect.js";
