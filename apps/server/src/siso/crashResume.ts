// @effect-diagnostics nodeBuiltinImport:off -- command ids from node:crypto, like the other siso server files.
import * as NodeCrypto from "node:crypto";

import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { CommandId, MessageId, type OrchestrationV2Run, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { SISO_CRASH_RESUME_COMMAND_PREFIX, sisoSeatThreadIds } from "./seatThreads.ts";

/** SISO: a seat's turn cut by a crash resumes itself (Agent Zero, 15 Oct: the disk filled, SISO Code crashed five times
    and the seats' turns stayed dead). Upstream's restart continuation covers a planned restart, but a crash can leave a
    turn `failed` rather than `cancelled`, and a continuation rejected while the database could not open is never
    retried (its command id is fixed). After each start this sweep looks at every owner seat
    (apps/server/src/siso/seatThreads.ts) once upstream has had its go, and resumes a turn that ended around the crash
    with nothing after it. Deduped by message id and by "a later run exists", and capped at three in a row like
    upstream, so a turn that keeps crashing the server cannot loop. */

/** How long before this start a turn may have ended and still count as cut by the crash. */
const CUT_WINDOW = Duration.minutes(15);
/** Upstream's continuation runs first; this sweep only picks up what it left. */
const SWEEP_DELAY = Duration.seconds(30);
const MAX_CHAIN = 3;

/** The seat's turn a crash cut, if its latest run ended (cancelled or failed) shortly before `startedAt`. */
export const crashCutRun = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  startedAt: DateTime.Utc,
): OrchestrationV2Run | undefined => {
  const latest = runs.reduce<OrchestrationV2Run | undefined>(
    (best, run) => (run.status !== "queued" && (!best || runRanAfter(run, best)) ? run : best),
    undefined,
  );
  if (!latest || (latest.status !== "cancelled" && latest.status !== "failed")) return;
  if (!latest.completedAt) return;
  if (DateTime.isLessThan(latest.completedAt, DateTime.subtractDuration(startedAt, CUT_WINDOW)))
    return;
  let chain = 0;
  for (
    let run: OrchestrationV2Run | undefined = latest;
    run?.restartContinuationOfRunId !== undefined && chain < MAX_CHAIN;
    run = runs.find((candidate) => candidate.id === run?.restartContinuationOfRunId)
  )
    chain += 1;
  return chain >= MAX_CHAIN ? undefined : latest;
};

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

export const resumeSeat = Effect.fn("siso.crashResume.seat")(function* (
  threadId: ThreadId,
  startedAt: DateTime.Utc,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { thread, runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
  const now = yield* DateTime.now;
  if (
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.settledOverride === "settled" ||
    (thread.snoozedUntil != null && DateTime.isGreaterThan(thread.snoozedUntil, now))
  )
    return;
  const cut = crashCutRun(runs, startedAt);
  if (!cut || thread.providerInstanceId !== cut.providerInstanceId) return;
  const messageId = MessageId.make(`message:siso-crash-resume:${cut.id}`);
  const upstreamMessageId = MessageId.make(`message:restart-continuation:${cut.id}`);
  const records = yield* threads.getThreadRecords(threadId, ["messages", "turnItems"], {
    messageIds: [messageId, upstreamMessageId],
    turnItemRunIds: [cut.id],
    turnItemTypes: ["run_interrupt_request"],
  });
  // Already resumed, or the user stopped this turn before the crash.
  if (
    records.messages.some(
      (message) => message.id === messageId || message.id === upstreamMessageId,
    ) ||
    records.turnItems.some((item) => item.runId === cut.id && item.type === "run_interrupt_request")
  )
    return;
  const at = clock.format(DateTime.toEpochMillis(cut.completedAt ?? now));
  const text = `SISO Code crashed at ${at} and resumed this turn.\n\nContinue where you left off.`;
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(
      `${SISO_CRASH_RESUME_COMMAND_PREFIX}${cut.id}:${NodeCrypto.randomUUID()}`,
    ),
    threadId,
    messageId,
    text,
    notification: {
      source: { kind: "system" },
      outcome: "updated",
      summary: `SISO Code crashed at ${at} and resumed this turn`,
      detail: text,
    },
    attachments: [],
    modelSelection: cut.modelSelection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
    restartContinuationOfRunId: cut.id,
  });
  yield* Effect.logInfo("siso: resumed a seat turn cut by a crash", { threadId, runId: cut.id });
});

/** Run once after each server start, forked. */
export const sisoResumeCrashCutSeatTurns = Effect.gen(function* () {
  const startedAt = yield* DateTime.now;
  yield* Effect.sleep(SWEEP_DELAY);
  yield* Effect.forEach(
    [...sisoSeatThreadIds()],
    (id) =>
      resumeSeat(ThreadId.make(id), startedAt).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("siso: could not resume a seat after a crash", { threadId: id, cause }),
        ),
      ),
    { discard: true },
  );
});
