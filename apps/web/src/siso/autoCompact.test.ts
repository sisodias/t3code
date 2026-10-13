import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { keepAutoCompact, readAutoCompact, withAutoCompact } from "./autoCompact";

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");

describe("per-thread auto-compact", () => {
  it("survives T3's descriptor filter for Claude only", () => {
    const options = withAutoCompact([{ id: "effort", value: "high" }], 500_000);
    const filtered = [{ id: "effort", value: "high" }];
    expect(readAutoCompact(keepAutoCompact(claude, options, filtered))).toBe(500_000);
    expect(keepAutoCompact(codex, options, filtered)).toBe(filtered);
  });

  it("clears back to the instance default", () => {
    const options = withAutoCompact([{ id: "effort", value: "high" }], 330_000);
    expect(withAutoCompact(options, null)).toEqual([{ id: "effort", value: "high" }]);
    expect(readAutoCompact(withAutoCompact(options, null))).toBeNull();
  });
});
