import type { OrchestrationV2ProviderThread } from "@t3tools/contracts";

/** SISO: settling a thread never cuts off a provider session whose background work is still running. An agent that
    ends its turn on "the ship is running, I'll be woken when it finishes" is woken by that work's task notification;
    T3's settle detached the session first, so the notification had no one to wake (EFFICIENCY, 15 Oct: a HALO lane
    settled 4.6 s after its turn while its ship ran, and its wake was lost; 47 lost wakes on 14-15 Oct). The session
    stays until the work ends; the idle release (ProviderSessionManager) already waits for background work. */
export const sisoSessionsWithBackgroundWork = (
  providerThreads: ReadonlyArray<
    Pick<OrchestrationV2ProviderThread, "providerSessionId" | "pendingBackgroundTasks">
  >,
): ReadonlySet<string> =>
  new Set(
    providerThreads.flatMap((providerThread) =>
      providerThread.providerSessionId !== null &&
      (providerThread.pendingBackgroundTasks?.length ?? 0) > 0
        ? [providerThread.providerSessionId]
        : [],
    ),
  );
