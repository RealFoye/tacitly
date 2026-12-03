/**
 * Claude via the official Anthropic SDK.
 *
 * - Structured outputs constrain the reply to the extraction schema.
 * - The system prompt is marked cacheable; it is identical for every session.
 * - Streaming avoids HTTP timeouts on long transcripts.
 * - Server-side refusal fallbacks are on by default, so a policy decline on
 *   one model is retried on a fallback model inside the same call.
 *
 * Credentials resolve the usual way: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
 * or a profile from `ant auth login`.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { type Extraction, ExtractionSchema } from "../schema.js";
import { type ExtractionProvider, type ExtractionRequest, ProviderError } from "./types.js";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicProviderOptions {
  model: string;
  effort: Effort;
  client?: Anthropic;
  /** Disable server-side refusal fallbacks (e.g. on platforms that reject the parameter). */
  fallbacks?: boolean;
}

export class AnthropicProvider implements ExtractionProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(private readonly options: AnthropicProviderOptions) {
    try {
      this.client = options.client ?? new Anthropic();
    } catch (err) {
      throw new ProviderError(
        `Cannot create an Anthropic client (${(err as Error).message}). Set ANTHROPIC_API_KEY or run \`ant auth login\`; or use --no-llm or --provider command.`,
        { fatal: true },
      );
    }
  }

  async extract(request: ExtractionRequest): Promise<Extraction> {
    const useFallbacks = this.options.fallbacks ?? true;
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = this.client.beta.messages.stream({
        model: this.options.model,
        max_tokens: 16000,
        system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: request.prompt }],
        output_config: {
          effort: this.options.effort,
          format: zodOutputFormat(ExtractionSchema),
        },
        ...(useFallbacks
          ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
          : {}),
      });
      message = await stream.finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        throw new ProviderError(
          "Anthropic authentication failed. Set ANTHROPIC_API_KEY or run `ant auth login`.",
          { fatal: true },
        );
      }
      if (err instanceof Anthropic.RateLimitError) {
        throw new ProviderError("Anthropic rate limit reached; try again later.", { fatal: true });
      }
      if (err instanceof Anthropic.APIConnectionError) {
        throw new ProviderError(`Cannot reach the Anthropic API: ${err.message}`, { fatal: true });
      }
      if (err instanceof Anthropic.APIError) {
        const retryable = err.status === undefined || err.status >= 500;
        throw new ProviderError(`Anthropic API error ${err.status ?? ""}: ${err.message}`, {
          retryable,
        });
      }
      // Anything else (e.g. no credentials could be resolved) affects every session.
      throw new ProviderError(`Anthropic client error: ${(err as Error).message}`, { fatal: true });
    }

    if (message.stop_reason === "refusal") {
      throw new ProviderError("The model declined to process this session; it was skipped.");
    }
    if (message.stop_reason === "max_tokens") {
      throw new ProviderError("The extraction was cut off (max_tokens); the session was skipped.");
    }
    const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderError("The model returned malformed JSON; the session was skipped.");
    }
    const parsed = ExtractionSchema.safeParse(json);
    if (!parsed.success) {
      throw new ProviderError(`The model output did not match the schema: ${parsed.error.message}`);
    }
    return parsed.data;
  }
}
