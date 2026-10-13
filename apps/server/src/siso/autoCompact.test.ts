import { describe, expect, it } from "@effect/vitest";

import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";

import { compileClaudeModelSelection } from "../claudeModelOptions.ts";

const selection = (options: NonNullable<ModelSelection["options"]>): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claude-fuze"),
  model: "claude-opus-4-6",
  options,
});

describe("per-thread auto-compact", () => {
  it("passes the thread's point to the SDK and reopens the query when it changes", () => {
    const before = compileClaudeModelSelection(selection([{ id: "effort", value: "high" }]));
    const after = compileClaudeModelSelection(
      selection([
        { id: "effort", value: "high" },
        { id: "autoCompactWindow", value: "500000" },
      ]),
    );
    expect(before.settings).not.toHaveProperty("autoCompactWindow");
    expect(after.settings).toMatchObject({ autoCompactWindow: 500_000 });
    expect(after.queryIdentity).not.toBe(before.queryIdentity);
  });

  it("ignores a point outside the SDK's range", () => {
    for (const value of ["50000", "2000000", "abc"]) {
      expect(
        compileClaudeModelSelection(selection([{ id: "autoCompactWindow", value }])).settings,
      ).not.toHaveProperty("autoCompactWindow");
    }
  });
});
