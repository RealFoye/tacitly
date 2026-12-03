import { z } from "zod";
import { KINDS } from "../core/types.js";

/**
 * What the model returns for one session. Kept deliberately flat (no length
 * constraints, no optional fields) so it works with structured outputs on any
 * provider; lengths are enforced after parsing.
 */
export const ExtractedItemSchema = z.object({
  kind: z.enum(KINDS),
  title: z.string(),
  summary: z.string(),
  when: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  general: z.boolean(),
  confirmed_by_user: z.boolean(),
  /** Id of an already-known card this item restates, or "" when it is new. */
  same_as: z.string().default(""),
  evidence: z.array(z.object({ turn: z.number().int(), quote: z.string() })),
});

export const ExtractionSchema = z.object({
  items: z.array(ExtractedItemSchema),
});

export type ExtractedItem = z.infer<typeof ExtractedItemSchema>;
export type Extraction = z.infer<typeof ExtractionSchema>;
