import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Regression: Failed Delegated Wake Redelivery", () => {
  const story = Story.make({ name: "failed-wake-redelivery" });

  it.effect(
    "replays a failed delegated wake once without reconcile warning when no side effects ran",
    () => {
      const parent = Thread.ref("fw-replay-parent");
      const child = Thread.ref("fw-replay-child");
      return story(
        Story.runningTurn(parent, "delegate work"),
        Story.when(Thread.delegate(parent, "run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHILD_DONE_CLEAN")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake 1 starts and fails before running any tool or command.
        Story.turnStarts(parent, /CHILD_DONE_CLEAN/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Transient stream disconnect",
            class: "transport_error",
          }),
        ),

        // Exactly one automatic replay starts with the child's result and no reconcile note.
        Story.turnStarts(parent, /CHILD_DONE_CLEAN/),
        Story.projection(parent, (p) => {
          const redelivered = p.messages.find((m) => m.delegatedCompletion?.generation === 2);
          assert.isDefined(redelivered);
          assert.notInclude(redelivered.text, "failed after receiving this result");
          assert.include(redelivered.text, "CHILD_DONE_CLEAN");
        }),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );

  it.effect(
    "prepends reconcile-first warning when the failed wake run already executed a command",
    () => {
      const parent = Thread.ref("fw-side-effect-parent");
      const child = Thread.ref("fw-side-effect-child");
      return story(
        Story.runningTurn(parent, "delegate build"),
        Story.when(Thread.delegate(parent, "build app", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /build app/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "BUILD_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake 1 runs a command and then fails.
        Story.turnStarts(parent, /BUILD_PASSED/),
        Story.emit(
          Provider.commandItem(parent, {
            id: "cmd:fw-git-commit",
            command: "git commit -m ship",
            status: "completed",
          }),
        ),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Provider crashed mid-turn",
            class: "provider_error",
          }),
        ),

        // Redelivered wake warns the owner to reconcile before re-running completed work.
        Story.turnStarts(parent, /failed after receiving this result/),
        Story.projection(parent, (p) => {
          const failedRun = p.runs[1];
          const redelivered = p.messages.find((m) => m.delegatedCompletion?.generation === 2);
          assert.isDefined(failedRun);
          assert.isDefined(redelivered);
          assert.include(
            redelivered.text,
            `Your previous turn (run ${failedRun.id}) failed after receiving this result`,
          );
          assert.include(redelivered.text, "Check what already took effect");
          assert.include(redelivered.text, "BUILD_PASSED");
        }),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "reopens an acknowledged task with reconcile-first warning when the observing wake run fails",
    () => {
      const parent = Thread.ref("fw-ack-parent");
      const child = Thread.ref("fw-ack-child");
      return story(
        Story.runningTurn(parent, "delegate audit"),
        Story.when(Thread.delegate(parent, "audit repo", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /audit repo/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "AUDIT_OK")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake 1 reads the task result via task_status (acknowledges it), then dies.
        Story.turnStarts(parent, /AUDIT_OK/),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Stream reset after task_status",
            class: "transport_error",
          }),
        ),

        // Task is reopened once with reconcile-first warning naming the failed run.
        Story.turnStarts(parent, /failed after receiving this result/),
        Story.projection(parent, (p) => {
          const failedRun = p.runs[1];
          const redelivered = p.messages.find((m) => m.delegatedCompletion?.generation === 2);
          assert.isDefined(failedRun);
          assert.isDefined(redelivered);
          assert.include(
            redelivered.text,
            `Your previous turn (run ${failedRun.id}) failed after receiving this result`,
          );
          assert.include(redelivered.text, "AUDIT_OK");
        }),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect("caps automatic redelivery at one attempt when the redelivered wake also fails", () => {
    const parent = Thread.ref("fw-cap-parent");
    const child = Thread.ref("fw-cap-child");
    return story(
      Story.runningTurn(parent, "delegate flaky task"),
      Story.when(Thread.delegate(parent, "check status", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /check status/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.emit(Provider.assistantMessage(child, "STATUS_READY")),
      Story.emit(Provider.turnCompleted(child)),

      // Wake 1 fails -> redelivered once as Wake 2.
      Story.turnStarts(parent, /STATUS_READY/),
      Story.emit(
        Provider.turnFailed(parent, {
          message: "First failure",
          class: "transport_error",
        }),
      ),

      // Wake 2 also fails -> cap reached, no Wake 3.
      Story.turnStarts(parent, /STATUS_READY/),
      Story.emit(
        Provider.turnFailed(parent, {
          message: "Second consecutive failure",
          class: "transport_error",
        }),
      ),

      Story.runs(parent, ["completed", "failed", "failed"]),
      Story.projection(parent, (p) => {
        assert.isUndefined(p.messages.find((m) => m.delegatedCompletion?.generation === 3));
        assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
      }),
    );
  });

  it.effect("does not redeliver when the user stops the wake run or disposes the task", () => {
    const stoppedParent = Thread.ref("fw-stop-parent");
    const stoppedChild = Thread.ref("fw-stop-child");
    const disposedParent = Thread.ref("fw-dispose-parent");
    const disposedChild = Thread.ref("fw-dispose-child");
    return story(
      // Case 1: Stop requested on wake run -> interrupted, no redelivery.
      Story.runningTurn(stoppedParent, "delegate stop case"),
      Story.when(
        Thread.delegate(stoppedParent, "stop worker", {
          as: stoppedChild,
          completionWake: "always",
        }),
      ),
      Story.turnStarts(stoppedChild, /stop worker/),
      Story.emit(Provider.turnCompleted(stoppedParent)),
      Story.emit(Provider.assistantMessage(stoppedChild, "STOP_RESULT")),
      Story.emit(Provider.turnCompleted(stoppedChild)),
      Story.turnStarts(stoppedParent, /STOP_RESULT/),
      Story.when(Thread.stop(stoppedParent)),
      Story.turnInterrupts(stoppedParent),
      Story.runs(stoppedParent, ["completed", "interrupted"]),
      Story.projection(stoppedParent, (p) => {
        assert.isUndefined(p.messages.find((m) => m.delegatedCompletion?.generation === 2));
        assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
      }),

      // Case 2: Task disposed before wake run fails.
      Story.runningTurn(disposedParent, "delegate dispose case"),
      Story.when(
        Thread.delegate(disposedParent, "dispose worker", {
          as: disposedChild,
          completionWake: "always",
        }),
      ),
      Story.turnStarts(disposedChild, /dispose worker/),
      Story.emit(Provider.turnCompleted(disposedParent)),
      Story.emit(Provider.assistantMessage(disposedChild, "DISPOSE_RESULT")),
      Story.emit(Provider.turnCompleted(disposedChild)),
      Story.turnStarts(disposedParent, /DISPOSE_RESULT/),
      Story.when(Thread.disposeDelegated(disposedParent, disposedChild)),
      Story.emit(
        Provider.turnFailed(disposedParent, {
          message: "Failed after dispose",
          class: "transport_error",
        }),
      ),
      Story.runs(disposedParent, ["completed", "failed"]),
      Story.projection(disposedParent, (p) => {
        assert.isUndefined(p.messages.find((m) => m.delegatedCompletion?.generation === 2));
        assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
      }),
    );
  });

  it.effect(
    "defers usage_limit failures to limit-fallback without double redelivering from finalize",
    () => {
      const parent = Thread.ref("fw-quota-parent");
      const child = Thread.ref("fw-quota-child");
      return story(
        Story.runningTurn(parent, "delegate quota case"),
        Story.when(
          Thread.delegate(parent, "quota worker", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /quota worker/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "QUOTA_RESULT")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /QUOTA_RESULT/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "API rate limit reached.",
            class: "usage_limit",
            code: "usageLimitExceeded",
            resetInMs: 60_000,
          }),
        ),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          assert.isUndefined(p.messages.find((m) => m.delegatedCompletion?.generation === 2));
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );
});
