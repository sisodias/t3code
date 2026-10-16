import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexErrors from "effect-codex-app-server/errors";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/**
 * T3 already decides when an idle thread can be unsubscribed, including pins
 * for background tools. Avoid a second Codex grace period retaining its MCP
 * children after that decision. This is a process-start setting, not a thread
 * override. Explicit provider launch arguments can restore a grace period.
 * Verified in Codex 0.156.1 and 0.159.3: core/config.schema.json.
 */
export const CODEX_LIFECYCLE_ARGS = ["-c", "thread_unload_delay_secs=0"] as const;

/** Register before requesting resume: native shutdown can finish before its
 * closing error reaches us. Retry that error once, after the matching receipt.
 */
export const makeCodexThreadCloseRetry = Effect.fn("makeCodexThreadCloseRetry")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
) {
  const waiters = new Map<string, Set<Deferred.Deferred<void>>>();
  yield* client.handleServerNotification("thread/closed", ({ threadId }) =>
    Effect.forEach(waiters.get(threadId) ?? [], (waiter) =>
      Deferred.succeed(waiter, undefined),
    ).pipe(Effect.asVoid),
  );
  return (threadId: string, resume: Effect.Effect<unknown, CodexErrors.CodexAppServerError>) =>
    Effect.acquireUseRelease(
      Effect.gen(function* () {
        const closed = yield* Deferred.make<void>();
        const pending = waiters.get(threadId) ?? new Set<Deferred.Deferred<void>>();
        pending.add(closed);
        waiters.set(threadId, pending);
        return closed;
      }),
      (closed) =>
        resume.pipe(
          Effect.catchTags({
            CodexAppServerRequestError: (cause) =>
              cause.code === -32600 &&
              (cause.errorMessage ===
                `thread ${threadId} is closing; retry thread/resume after the thread is closed` ||
                cause.errorMessage ===
                  `thread ${threadId} is closing; retry after the thread is closed`)
                ? Deferred.await(closed).pipe(Effect.timeout("10 seconds"), Effect.andThen(resume))
                : Effect.fail(cause),
          }),
        ),
      (closed) =>
        Effect.sync(() => {
          const pending = waiters.get(threadId);
          pending?.delete(closed);
          if (pending?.size === 0) waiters.delete(threadId);
        }),
    );
});
