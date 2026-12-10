import type { OrchestrationV2ProviderTurn, OrchestrationV2Subagent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { summarizeThreadSubagents, summarizeThreadTokens } from "./threadInfo.logic";

function makeTurn(overrides: Partial<OrchestrationV2ProviderTurn>): OrchestrationV2ProviderTurn {
  return {
    id: "turn-1",
    providerThreadId: "pt-1",
    nodeId: "node-1",
    runAttemptId: "attempt-1",
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: null,
    completedAt: null,
    ...overrides,
  } as OrchestrationV2ProviderTurn;
}

function makeSubagent(status: OrchestrationV2Subagent["status"]): OrchestrationV2Subagent {
  return {
    id: `sub-${status}`,
    status,
  } as unknown as OrchestrationV2Subagent;
}

describe("summarizeThreadTokens", () => {
  it("sums settled turnTokenUsage across turns including otherUsage without double-counting cached or reasoning tokens", () => {
    const summary = summarizeThreadTokens([
      makeTurn({
        id: "t1" as OrchestrationV2ProviderTurn["id"],
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 100_000,
          cachedInputTokens: 80_000,
          cacheCreationTokens: 5_000,
          outputTokens: 12_000,
          reasoningTokens: 4_000,
          hasSubagents: true,
          models: ["claude-opus-5-5"],
          otherUsage: { inputTokens: 20_000, outputTokens: 3_000 },
        },
      }),
      makeTurn({
        id: "t2" as OrchestrationV2ProviderTurn["id"],
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 40_000,
          cachedInputTokens: 30_000,
          outputTokens: 8_000,
          hasSubagents: false,
          models: ["claude-sonnet-5-5"],
        },
      }),
      // Dropped turn must not count.
      makeTurn({
        id: "t3" as OrchestrationV2ProviderTurn["id"],
        promptDropped: true,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 999_000,
          outputTokens: 999_000,
          hasSubagents: false,
        },
      }),
    ]);

    expect(summary).toEqual({
      totalTokens: 183_000,
      inputTokens: 140_000,
      uncachedInputTokens: 25_000,
      cachedInputTokens: 110_000,
      cacheCreationTokens: 5_000,
      outputTokens: 20_000,
      reasoningTokens: 4_000,
      otherTokens: 23_000,
      turnCount: 2,
      reportedTurnCount: 2,
      isPartial: false,
      hasNativeSubagentUsage: true,
      models: ["claude-opus-5-5", "claude-sonnet-5-5"],
    });
  });

  it("falls back to live tokenUsage while a turn is running and marks summary partial", () => {
    const summary = summarizeThreadTokens([
      makeTurn({
        status: "running",
        model: "gemini-4-neon",
        tokenUsage: {
          usedTokens: 55_000,
          inputTokens: 50_000,
          cachedInputTokens: 35_000,
          outputTokens: 5_000,
          reasoningOutputTokens: 2_000,
          updatedAt: "2026-12-10T21:00:00Z",
        },
      }),
    ]);

    expect(summary.totalTokens).toBe(55_000);
    expect(summary.inputTokens).toBe(50_000);
    expect(summary.cachedInputTokens).toBe(35_000);
    expect(summary.uncachedInputTokens).toBe(15_000);
    expect(summary.outputTokens).toBe(5_000);
    expect(summary.reasoningTokens).toBe(2_000);
    expect(summary.isPartial).toBe(true);
    expect(summary.models).toEqual(["gemini-4-neon"]);
  });

  it("derives input from usedTokens when live tokenUsage omits inputTokens", () => {
    const summary = summarizeThreadTokens([
      makeTurn({
        tokenUsage: {
          usedTokens: 12_000,
          outputTokens: 2_000,
          updatedAt: "2026-12-10T21:00:00Z",
        },
      }),
    ]);

    expect(summary.inputTokens).toBe(10_000);
    expect(summary.outputTokens).toBe(2_000);
    expect(summary.totalTokens).toBe(12_000);
    expect(summary.isPartial).toBe(true);
  });
});

describe("summarizeThreadSubagents", () => {
  it("counts active, completed, and failed subagents", () => {
    const summary = summarizeThreadSubagents(
      [
        makeSubagent("running"),
        makeSubagent("waiting"),
        makeSubagent("completed"),
        makeSubagent("completed"),
        makeSubagent("failed"),
        makeSubagent("cancelled"),
      ],
      false,
    );

    expect(summary).toEqual({
      total: 6,
      active: 2,
      completed: 2,
      failed: 2,
      hasNativeSubagentUsage: false,
    });
  });
});
