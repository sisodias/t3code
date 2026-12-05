import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { mergeThreadAgentCard } from "./threadAgentCard.ts";

describe("mergeThreadAgentCard", () => {
  it("replaces only the fields given", () => {
    const first = DateTime.makeUnsafe("2026-12-05T10:00:00Z");
    const second = DateTime.makeUnsafe("2026-12-05T11:00:00Z");
    const card = mergeThreadAgentCard(
      null,
      { role: "Docs worker", lifespan: "task", done: ["Read the code"] },
      first,
    );
    const next = mergeThreadAgentCard(card, { now: "Writing the page", done: [] }, second);
    assert.deepEqual(next, {
      role: "Docs worker",
      lifespan: "task",
      now: "Writing the page",
      done: [],
      updatedAt: second,
    });
  });
});
