/**
 * Use any command-line model: the prompt is written to the command's stdin
 * and a JSON object is read from its stdout. Examples:
 *
 *   "claude -p --output-format text"
 *   "llm -m some-model"
 *   "ollama run some-model"
 *
 * This keeps tacitly provider-neutral without bundling every vendor SDK.
 */
import { spawn } from "node:child_process";
import { z } from "zod";
import { type Extraction, ExtractionSchema } from "../schema.js";
import { type ExtractionProvider, type ExtractionRequest, ProviderError } from "./types.js";

export interface CommandProviderOptions {
  command: string;
  timeoutMs?: number;
}

/** Pull the outermost JSON object out of free-form model output. */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ProviderError("No JSON object found in command output.");
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch (err) {
    throw new ProviderError(`Command output is not valid JSON: ${(err as Error).message}`);
  }
}

export class CommandProvider implements ExtractionProvider {
  readonly name = "command";
  constructor(private readonly options: CommandProviderOptions) {}

  async extract(request: ExtractionRequest): Promise<Extraction> {
    const schema = JSON.stringify(z.toJSONSchema(ExtractionSchema));
    const input = `${request.system}\n\n${request.prompt}\n\nRespond with only a JSON object that matches this JSON Schema, and nothing else:\n${schema}\n`;
    const output = await run(this.options.command, input, this.options.timeoutMs ?? 300_000);
    const parsed = ExtractionSchema.safeParse(extractJsonObject(output));
    if (!parsed.success) {
      throw new ProviderError(`Command output did not match the schema: ${parsed.error.message}`);
    }
    return parsed.data;
  }
}

function run(command: string, input: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
    const child = spawn(shell, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(
        new ProviderError(`Command timed out after ${Math.round(timeoutMs / 1000)}s`, {
          retryable: true,
        }),
      );
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new ProviderError(`Cannot run command: ${err.message}`, { fatal: true }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else {
        reject(
          new ProviderError(`Command exited with ${code}: ${stderr.trim().slice(0, 300)}`, {
            retryable: true,
          }),
        );
      }
    });
    child.stdin.on("error", () => {
      // the command may exit before reading all input; the close handler reports it
    });
    child.stdin.end(input);
  });
}
