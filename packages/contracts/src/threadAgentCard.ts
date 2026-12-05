import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** `standing`: a long-lived agent that keeps a role. `task`: one job, then done. */
export const ThreadAgentCardLifespan = Schema.Literals(["standing", "task"]);
export type ThreadAgentCardLifespan = typeof ThreadAgentCardLifespan.Type;

const CardLine = TrimmedNonEmptyString.check(Schema.isMaxLength(280));
const CardList = Schema.Array(CardLine).check(Schema.isMaxLength(20));

const cardFields = {
  role: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(80))).annotate({
    description: "Short role name, such as 'SISO lead' or 'docs worker'.",
  }),
  lifespan: Schema.optional(ThreadAgentCardLifespan).annotate({
    description: "standing for a long-lived agent; task for one job.",
  }),
  about: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1000))).annotate({
    description: "What this agent is for and what it owns.",
  }),
  now: Schema.optional(CardLine).annotate({ description: "What it is doing right now." }),
  done: Schema.optional(CardList).annotate({
    description: "Finished work, newest first. Up to 20 lines.",
  }),
  next: Schema.optional(CardList).annotate({ description: "Queued work. Up to 20 lines." }),
};

/** What an agent writes about itself. Each field given replaces that field; the others stay. */
export const ThreadAgentCardInput = Schema.Struct(cardFields);
export type ThreadAgentCardInput = typeof ThreadAgentCardInput.Type;

/** The agent's self-description, shown under the thread's Info button. */
export const ThreadAgentCard = Schema.Struct({
  ...cardFields,
  updatedAt: Schema.DateTimeUtc,
});
export type ThreadAgentCard = typeof ThreadAgentCard.Type;

/** Lays `input` over `current`: a field given replaces that field, the rest are kept. */
export function mergeThreadAgentCard(
  current: ThreadAgentCard | null | undefined,
  input: ThreadAgentCardInput,
  updatedAt: ThreadAgentCard["updatedAt"],
): ThreadAgentCard {
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) merged[key] = value;
  }
  return { ...(merged as Omit<ThreadAgentCard, "updatedAt">), updatedAt };
}
