import type { Extraction } from "../schema.js";

export interface ExtractionRequest {
  system: string;
  prompt: string;
  /** Stable key for the session, used by the replay provider. */
  key: string;
}

/** A model behind a single call: transcript in, validated extraction out. */
export interface ExtractionProvider {
  readonly name: string;
  extract(request: ExtractionRequest): Promise<Extraction>;
}

/**
 * - `retryable`: the session should be tried again on a later run.
 * - `fatal`: stop this run; later sessions would fail the same way
 *   (missing credentials, rate limits, network). Fatal errors are always retryable.
 */
export class ProviderError extends Error {
  readonly retryable: boolean;
  readonly fatal: boolean;

  constructor(message: string, options: { retryable?: boolean; fatal?: boolean } = {}) {
    super(message);
    this.name = "ProviderError";
    this.fatal = options.fatal ?? false;
    this.retryable = this.fatal || (options.retryable ?? false);
  }
}
