import {
  isDeliveredProviderTurn,
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";

export type ThreadDetailsInfoThread = Pick<
  OrchestrationV2AppThread,
  "title" | "agentCard" | "lineage" | "createdAt"
>;

export interface ThreadDetailsInfoInput {
  readonly thread: ThreadDetailsInfoThread;
  readonly providerTurns: readonly OrchestrationV2ProviderTurn[];
  readonly subagents: readonly OrchestrationV2Subagent[];
}

export interface ThreadTokenSummary {
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly otherTokens: number;
  readonly turnCount: number;
  readonly reportedTurnCount: number;
  readonly isPartial: boolean;
  readonly hasNativeSubagentUsage: boolean;
  readonly models: readonly string[];
}

export interface ThreadSubagentSummary {
  readonly total: number;
  readonly active: number;
  readonly completed: number;
  readonly failed: number;
  readonly hasNativeSubagentUsage: boolean;
}

/**
 * Sums token spend across a thread's delivered provider turns.
 * Prefers settled `turnTokenUsage` (per-turn billing counts, where `inputTokens` already includes
 * cache reads/writes and `outputTokens` includes `reasoningTokens`); falls back to live
 * `tokenUsage` while a turn is running or when `turnTokenUsage` is unavailable.
 */
export function summarizeThreadTokens(
  providerTurns: readonly OrchestrationV2ProviderTurn[],
): ThreadTokenSummary {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let otherTokens = 0;
  let turnCount = 0;
  let reportedTurnCount = 0;
  let isPartial = false;
  let hasNativeSubagentUsage = false;
  const models: string[] = [];
  const seenModels = new Set<string>();

  const recordModel = (model: string | undefined) => {
    const trimmed = model?.trim();
    if (!trimmed || seenModels.has(trimmed)) return;
    seenModels.add(trimmed);
    models.push(trimmed);
  };

  for (const turn of providerTurns) {
    if (!isDeliveredProviderTurn(turn)) continue;
    turnCount += 1;

    const settled = turn.turnTokenUsage;
    if (settled?.hasSubagents) hasNativeSubagentUsage = true;
    for (const model of settled?.models ?? []) recordModel(model);
    if (!settled?.models?.length) recordModel(turn.model);

    const hasSettledCounts =
      settled !== undefined &&
      (settled.inputTokens !== undefined || settled.outputTokens !== undefined);

    if (hasSettledCounts && settled) {
      reportedTurnCount += 1;
      inputTokens += settled.inputTokens ?? 0;
      cachedInputTokens += settled.cachedInputTokens ?? 0;
      cacheCreationTokens += settled.cacheCreationTokens ?? 0;
      outputTokens += settled.outputTokens ?? 0;
      reasoningTokens += settled.reasoningTokens ?? 0;
      otherTokens +=
        (settled.otherUsage?.inputTokens ?? 0) + (settled.otherUsage?.outputTokens ?? 0);
      if (settled.usageStatus !== "complete") isPartial = true;
      continue;
    }

    const live = turn.tokenUsage;
    if (live !== undefined) {
      reportedTurnCount += 1;
      const liveOutput = live.outputTokens ?? 0;
      const liveInput = live.inputTokens ?? Math.max(0, live.usedTokens - liveOutput);
      inputTokens += liveInput;
      cachedInputTokens += live.cachedInputTokens ?? 0;
      outputTokens += liveOutput;
      reasoningTokens += live.reasoningOutputTokens ?? 0;
      isPartial = true;
      continue;
    }

    if (settled?.localCommand !== true) isPartial = true;
  }

  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens - cacheCreationTokens);
  const totalTokens = inputTokens + outputTokens + otherTokens;

  return {
    totalTokens,
    inputTokens,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    otherTokens,
    turnCount,
    reportedTurnCount,
    isPartial,
    hasNativeSubagentUsage,
    models,
  };
}

export function summarizeThreadSubagents(
  subagents: readonly OrchestrationV2Subagent[],
  hasNativeSubagentUsage: boolean,
): ThreadSubagentSummary {
  let active = 0;
  let completed = 0;
  let failed = 0;
  for (const subagent of subagents) {
    if (isOrchestrationV2WorkActive(subagent.status)) {
      active += 1;
    } else if (subagent.status === "completed") {
      completed += 1;
    } else if (
      subagent.status === "failed" ||
      subagent.status === "cancelled" ||
      subagent.status === "interrupted"
    ) {
      failed += 1;
    }
  }
  return {
    total: subagents.length,
    active,
    completed,
    failed,
    hasNativeSubagentUsage,
  };
}
