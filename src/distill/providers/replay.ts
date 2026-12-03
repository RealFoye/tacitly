/**
 * Replays recorded extractions from a JSON file keyed by `<source>:<session id>`.
 * Used by the test suite and the offline demo; also handy for evaluating
 * changes to merging and lifecycle rules without paying for model calls.
 */
import { readFile } from "node:fs/promises";
import { type Extraction, ExtractionSchema } from "../schema.js";
import { type ExtractionProvider, type ExtractionRequest, ProviderError } from "./types.js";

export class ReplayProvider implements ExtractionProvider {
  readonly name = "replay";
  private cache?: Record<string, unknown>;

  constructor(private readonly file: string) {}

  private async recordings(): Promise<Record<string, unknown>> {
    if (!this.cache) {
      try {
        this.cache = JSON.parse(await readFile(this.file, "utf8")) as Record<string, unknown>;
      } catch (err) {
        throw new ProviderError(`Cannot read replay file ${this.file}: ${(err as Error).message}`);
      }
    }
    return this.cache;
  }

  async extract(request: ExtractionRequest): Promise<Extraction> {
    const recordings = await this.recordings();
    const value = recordings[request.key];
    if (value === undefined) return { items: [] };
    const parsed = ExtractionSchema.safeParse(value);
    if (!parsed.success) {
      throw new ProviderError(`Invalid recording for ${request.key}: ${parsed.error.message}`);
    }
    return parsed.data;
  }
}
