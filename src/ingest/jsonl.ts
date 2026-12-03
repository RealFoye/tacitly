/**
 * The open import format: JSON Lines where every line is one episode (see
 * docs/episode-format.md). Use it to feed tacitly from server-side agents,
 * chat products, or any trace store you can export from.
 */
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { expandHome } from "../core/kb.js";
import {
  type Episode,
  type EpisodeRef,
  type ListOptions,
  parseEpisode,
  type SourceAdapter,
} from "./episode.js";
import { type FoundFile, fileFingerprint, walkFiles } from "./fs.js";

export class EpisodeFileError extends Error {
  constructor(file: string, line: number, message: string) {
    super(`${file}:${line}: ${message}`);
    this.name = "EpisodeFileError";
  }
}

export function parseEpisodeLines(text: string, file: string): Episode[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (file.endsWith(".json")) {
    const value = JSON.parse(trimmed) as unknown;
    const items = Array.isArray(value) ? value : [value];
    return items.map((item, i) => {
      try {
        return parseEpisode(item);
      } catch (err) {
        throw new EpisodeFileError(file, i + 1, (err as Error).message);
      }
    });
  }
  const episodes: Episode[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    try {
      episodes.push(parseEpisode(JSON.parse(line)));
    } catch (err) {
      throw new EpisodeFileError(file, i + 1, (err as Error).message);
    }
  });
  return episodes;
}

export class JsonlSource implements SourceAdapter {
  readonly name = "jsonl";
  constructor(private readonly paths: string[]) {}

  async *list(options: ListOptions): AsyncIterable<EpisodeRef> {
    for (const raw of this.paths) {
      const path = resolve(expandHome(raw));
      let files: FoundFile[] = [];
      try {
        const s = await stat(path);
        if (s.isDirectory()) {
          for await (const f of walkFiles(path, [".jsonl", ".json"])) files.push(f);
        } else {
          files = [{ path, size: s.size, modifiedAt: s.mtime }];
        }
      } catch {
        continue;
      }
      for (const file of files) {
        if (options.since && file.modifiedAt < options.since) continue;
        yield {
          source: this.name,
          id: basename(file.path),
          path: file.path,
          fingerprint: fileFingerprint(file),
          modifiedAt: file.modifiedAt,
        };
      }
    }
  }

  async load(ref: EpisodeRef): Promise<Episode[]> {
    return parseEpisodeLines(await readFile(ref.path, "utf8"), ref.path);
  }
}
