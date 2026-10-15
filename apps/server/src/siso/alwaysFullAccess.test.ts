import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { resolveRuntimeMode } from "../mcp/OrchestratorMcpService.ts";
import { exceededDispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import { sisoRuntimeMode } from "./alwaysFullAccess.ts";
import { parsePromptFile, promptFileName } from "./promptsRoute.ts";

describe("always full access", () => {
  beforeEach(() => {
    process.env.SISO_ALWAYS_FULL_ACCESS = "1";
  });
  afterEach(() => {
    delete process.env.SISO_ALWAYS_FULL_ACCESS;
  });

  it("runs every stored mode as full-access", () => {
    for (const mode of ["approval-required", "auto-accept-edits", "auto", "full-access"] as const)
      expect(sisoRuntimeMode(mode)).toBe("full-access");
  });

  it("lets a caller whose stored mode is narrower launch and touch full-access threads", () => {
    expect(Effect.runSync(resolveRuntimeMode("approval-required", undefined))).toBe("full-access");
    expect(Effect.runSync(resolveRuntimeMode("auto", "full-access"))).toBe("full-access");
    expect(
      exceededDispatchModeLimit(
        { runtimeMode: "approval-required", interactionMode: "default" },
        { runtimeMode: "full-access", interactionMode: "default" },
      ),
    ).toBeUndefined();
    // Plan mode is not a runtime mode; its limit still holds.
    expect(
      exceededDispatchModeLimit(
        { runtimeMode: "auto", interactionMode: "plan" },
        { runtimeMode: "full-access", interactionMode: "default" },
      ),
    ).toBe("interaction");
  });

  it("is off when switched off", () => {
    process.env.SISO_ALWAYS_FULL_ACCESS = "0";
    expect(sisoRuntimeMode("auto")).toBe("auto");
  });
});

describe("prompt bank files", () => {
  it("pastes the first fenced block, titled by the heading", () => {
    const prompt = parsePromptFile(
      "deeper-not-bigger.md",
      "# Deeper, not bigger\n\nWhy it exists.\n\n---\n\n```\nMake this deeper.\n\n1. Expert\n```\n\n```\nsecond\n```\n",
    );
    expect(prompt).toEqual({
      file: "deeper-not-bigger.md",
      title: "Deeper, not bigger",
      text: "Make this deeper.\n\n1. Expert",
    });
  });

  it("pastes the body when there is no fenced block, and keeps a longer fence whole", () => {
    expect(
      parsePromptFile("scout.md", "# SCOUT\nMap the territory.\nSTOP: when done.\n").text,
    ).toBe("Map the territory.\nSTOP: when done.");
    expect(parsePromptFile("x.md", "# X\n\n````\na\n```\nb\n```\n````\n").text).toBe(
      "a\n```\nb\n```",
    );
  });

  it("names a saved prompt from its title", () => {
    expect(promptFileName("Ship it, carefully!")).toBe("ship-it-carefully.md");
    expect(promptFileName("../../etc")).toBe("etc.md");
    expect(promptFileName("???")).toBeNull();
  });
});
