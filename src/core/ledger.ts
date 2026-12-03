/**
 * The ledger is an append-only JSONL log of what happened to knowledge:
 * what was learned, retrieved, opened, and whether it helped.
 *
 * Card files hold what was decided (and belong in git). The ledger holds
 * high-volume usage data (and stays out of git). Splitting them keeps diffs
 * meaningful: a pull request changes knowledge, not counters.
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export type Outcome = "helped" | "not_applicable" | "wrong";

export type LedgerEvent =
  | {
      t: "learned";
      at: string;
      id: string;
      action: "created" | "merged" | "suppressed" | "confirmed";
      source: string;
      session: string;
    }
  | {
      t: "retrieval";
      at: string;
      retrievalId: string;
      query: string;
      results: { id: string; version: number; score: number }[];
    }
  | { t: "open"; at: string; id: string; version: number; retrievalId?: string }
  | {
      t: "outcome";
      at: string;
      id: string;
      version: number;
      outcome: Outcome;
      retrievalId?: string;
      note?: string;
    }
  | {
      t: "session_use";
      at: string;
      id: string;
      session: string;
      source: string;
      /** What happened after the agent looked the card up in that session. Correlational. */
      followedBy: "confirmation" | "correction" | "success" | "failure" | "nothing";
      /** Card version when the session was processed. */
      version?: number;
    }
  | {
      t: "review";
      at: string;
      id: string;
      action: "accept" | "reject" | "edit" | "confirm" | "promote";
      by: string;
    };

export interface CardUsage {
  retrieved: number;
  opened: number;
  helped: number;
  wrong: number;
  notApplicable: number;
  usedInSessions: number;
  confirmedAfterUse: number;
  correctedAfterUse: number;
  /** Later sessions that used it and silently succeeded (tools worked, nobody objected). */
  succeededAfterUse: number;
  /** Later sessions that used it and silently failed. */
  failedAfterUse: number;
  lastUsed?: string;
}

/** The outcome tally lifecycle rules use: human and silent signals combined. */
export function tallyOf(u: CardUsage | undefined): {
  helped: number;
  wrong: number;
  notApplicable: number;
  succeededAfterUse: number;
  failedAfterUse: number;
} {
  return {
    helped: u?.helped ?? 0,
    wrong: u?.wrong ?? 0,
    notApplicable: u?.notApplicable ?? 0,
    succeededAfterUse: (u?.confirmedAfterUse ?? 0) + (u?.succeededAfterUse ?? 0),
    failedAfterUse: (u?.correctedAfterUse ?? 0) + (u?.failedAfterUse ?? 0),
  };
}

export function emptyUsage(): CardUsage {
  return {
    retrieved: 0,
    opened: 0,
    helped: 0,
    wrong: 0,
    notApplicable: 0,
    usedInSessions: 0,
    confirmedAfterUse: 0,
    correctedAfterUse: 0,
    succeededAfterUse: 0,
    failedAfterUse: 0,
  };
}

export class Ledger {
  constructor(readonly file: string) {}

  async append(event: LedgerEvent): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, `${JSON.stringify(event)}\n`, "utf8");
  }

  async read(): Promise<LedgerEvent[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const events: LedgerEvent[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line) as LedgerEvent);
      } catch {
        // A torn write from a crash should not make the whole ledger unreadable.
      }
    }
    return events;
  }

  /**
   * Usage per card. When `versions` is given, outcomes and opens are counted
   * only for each card's current version, so feedback about old wording does
   * not count for (or against) new wording.
   */
  async usage(versions?: Map<string, number>): Promise<Map<string, CardUsage>> {
    const usage = new Map<string, CardUsage>();
    const get = (id: string) => {
      let u = usage.get(id);
      if (!u) {
        u = emptyUsage();
        usage.set(id, u);
      }
      return u;
    };
    const current = (id: string, version: number) => {
      const known = versions?.get(id);
      return known === undefined || known === version;
    };
    for (const e of await this.read()) {
      switch (e.t) {
        case "retrieval":
          for (const r of e.results) {
            if (!current(r.id, r.version)) continue;
            const u = get(r.id);
            u.retrieved++;
            u.lastUsed = e.at;
          }
          break;
        case "open":
          if (current(e.id, e.version)) get(e.id).opened++;
          break;
        case "outcome": {
          if (!current(e.id, e.version)) break;
          const u = get(e.id);
          if (e.outcome === "helped") u.helped++;
          else if (e.outcome === "wrong") u.wrong++;
          else u.notApplicable++;
          u.lastUsed = e.at;
          break;
        }
        case "session_use": {
          if (e.version !== undefined && !current(e.id, e.version)) break;
          const u = get(e.id);
          u.usedInSessions++;
          if (e.followedBy === "confirmation") u.confirmedAfterUse++;
          if (e.followedBy === "correction") u.correctedAfterUse++;
          if (e.followedBy === "success") u.succeededAfterUse++;
          if (e.followedBy === "failure") u.failedAfterUse++;
          break;
        }
        default:
          break;
      }
    }
    return usage;
  }
}
