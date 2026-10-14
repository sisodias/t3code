import { describe, expect, it } from "@effect/vitest";

import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";

import { compileClaudeModelSelection } from "../claudeModelOptions.ts";
import { sisoAutoCompactQuerySettings } from "./autoCompact.ts";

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

describe("default-on auto-compact", () => {
  const off = { autoCompact: false, autoCompactWindow: "330000" };
  const on = { autoCompact: true, autoCompactWindow: "330000" };

  it("keeps Claude from compacting on its own unless the instance switch is on", () => {
    expect(sisoAutoCompactQuerySettings({}, off, undefined)).toMatchObject({
      autoCompactEnabled: false,
    });
    expect(sisoAutoCompactQuerySettings({}, on, undefined)).toEqual({
      autoCompactWindow: 330_000,
      autoCompactEnabled: true,
    });
  });

  it("compacts at 250k when the login sets no point", () => {
    expect(
      sisoAutoCompactQuerySettings({}, { autoCompact: true, autoCompactWindow: "" }, undefined),
    ).toEqual({ autoCompactWindow: 250_000, autoCompactEnabled: true });
  });

  it("turns it on at the thread's own point, which beats the instance's", () => {
    expect(sisoAutoCompactQuerySettings({ autoCompactWindow: 500_000 }, off, 500_000)).toEqual({
      autoCompactWindow: 500_000,
      autoCompactEnabled: true,
    });
  });

  it("leaves file-path settings and instanceless queries alone", () => {
    expect(sisoAutoCompactQuerySettings("/tmp/s.json", off, undefined)).toBe("/tmp/s.json");
    expect(sisoAutoCompactQuerySettings(undefined, undefined, undefined)).toBeUndefined();
  });
});

describe("Haiku auto-compact", () => {
  it("compacts Haiku at 100k unless the thread set its own point", () => {
    const haiku = (options: NonNullable<ModelSelection["options"]>): ModelSelection => ({
      ...selection(options),
      model: "claude-haiku-4-5",
    });
    expect(compileClaudeModelSelection(haiku([])).settings).toMatchObject({
      autoCompactWindow: 100_000,
    });
    expect(
      compileClaudeModelSelection(haiku([{ id: "autoCompactWindow", value: "200000" }])).settings,
    ).toMatchObject({ autoCompactWindow: 200_000 });
    expect(compileClaudeModelSelection(selection([])).settings).not.toHaveProperty(
      "autoCompactWindow",
    );
  });
});
