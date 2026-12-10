import {
  ThreadId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadDetailsInfo } from "./ThreadAgentInfo";

const at = DateTime.makeUnsafe("2026-12-10T10:00:00Z");

const baseThread = {
  title: "Fix the sidebar",
  createdAt: at,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread:info"),
  },
  agentCard: null,
};

const sampleTurns: OrchestrationV2ProviderTurn[] = [
  {
    id: "turn-1",
    providerThreadId: "pt-1",
    nodeId: "node-1",
    runAttemptId: "attempt-1",
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: at,
    completedAt: at,
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: 120_000,
      cachedInputTokens: 95_000,
      outputTokens: 18_000,
      reasoningTokens: 6_000,
      hasSubagents: false,
      models: ["claude-opus-5-5"],
    },
  } as unknown as OrchestrationV2ProviderTurn,
];

const sampleSubagents = [
  { id: "sub-1", status: "running" },
  { id: "sub-2", status: "completed" },
] as unknown as OrchestrationV2Subagent[];

it("auto-populates tokens, subagents, and spawned time inside a collapsible Thread info dropdown with no missing-card nag", async () => {
  await using _screen = await render(
    <ThreadDetailsInfo
      compact={false}
      info={{
        thread: baseThread,
        providerTurns: sampleTurns,
        subagents: sampleSubagents,
      }}
    />,
  );

  // Collapsed summary shows token total and subagent count right away.
  await expect.element(page.getByText("138k tok")).toBeVisible();
  await expect.element(page.getByText(/2 subagents/)).toBeVisible();

  // Expand the dropdown to inspect full breakdown.
  await page.getByRole("button", { name: "Expand thread info" }).click();
  await expect.element(page.getByText(/138k total/)).toBeVisible();
  await expect.element(page.getByText(/120k \(95k cached\)/)).toBeVisible();
  await expect.element(page.getByText(/18k \(6k reasoning\)/)).toBeVisible();
  await expect.element(page.getByText(/2 \(1 active, 1 done\)/)).toBeVisible();
  await expect.element(page.getByText("claude-opus-5-5")).toBeVisible();
  await expect.element(page.getByText(/has not written its card yet/)).not.toBeInTheDocument();
});

it("still renders optional agentCard fields inside the expanded dropdown when provided", async () => {
  await using _screen = await render(
    <ThreadDetailsInfo
      compact={false}
      info={{
        thread: {
          ...baseThread,
          agentCard: {
            role: "SISO lead",
            lifespan: "standing",
            about: "Owns the T3 fork.",
            now: "Testing the sidebar fix",
            done: ["Found the CSS rule"],
            next: ["Ship the build"],
            updatedAt: at,
          },
        },
        providerTurns: sampleTurns,
        subagents: [],
      }}
    />,
  );

  await expect.element(page.getByText("Long-term agent")).toBeVisible();
  await page.getByRole("button", { name: "Expand thread info" }).click();
  await expect.element(page.getByText("SISO lead")).toBeVisible();
  await expect.element(page.getByText("Owns the T3 fork.")).toBeVisible();
  await expect.element(page.getByText("Testing the sidebar fix")).toBeVisible();
});
