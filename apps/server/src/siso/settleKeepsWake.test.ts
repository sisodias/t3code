import { ProviderSessionId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { sisoSessionsWithBackgroundWork } from "./settleKeepsWake.ts";

const session = (id: string) => ProviderSessionId.make(id);

describe("a settle keeps a session whose background work still runs", () => {
  it("names only sessions with pending background work", () => {
    const busy = sisoSessionsWithBackgroundWork([
      { providerSessionId: session("ship"), pendingBackgroundTasks: [{ taskId: "b1", kind: "command" }] },
      { providerSessionId: session("idle"), pendingBackgroundTasks: [] },
      { providerSessionId: session("old"), pendingBackgroundTasks: undefined },
      { providerSessionId: null, pendingBackgroundTasks: [{ taskId: "b2", kind: "subagent" }] },
    ]);
    expect([...busy]).toEqual(["ship"]);
  });
});
