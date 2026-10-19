import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { armSelfCompact } from "./compactRoute.ts";

function fakeThread() {
  const sent: Array<{ commandId: string; messageId: string; text: string; status: string }> = [];
  const service = {
    hasReceipt: (commandId: string) =>
      Effect.succeed(sent.some((entry) => entry.commandId === commandId)),
    getThreadRecords: () =>
      Effect.succeed({
        runs: sent.map((entry, ordinal) => ({
          id: `run:${entry.messageId}`,
          ordinal,
          status: entry.status,
          userMessageId: entry.messageId,
        })),
        messages: sent.map((entry) => ({ id: entry.messageId, text: entry.text, attachments: [] })),
      }),
    sendToThread: (input: { commandId: string; messageId: string; text: string }) =>
      Effect.sync(() => {
        sent.push({ ...input, status: "queued" });
        return {};
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"];
  const arm = (key: string) =>
    armSelfCompact({
      projectId: ProjectId.make("project:compact"),
      threadId: ThreadId.make("thread:compact"),
      key,
      resume: "Compacted. Carry on.",
    }).pipe(Effect.provideService(ThreadManagementService.ThreadManagementService, service));
  return { sent, arm };
}

describe("armSelfCompact", () => {
  it.effect("queues one /compact however often a slow request is retried", () =>
    Effect.gen(function* () {
      const thread = fakeThread();
      expect(yield* thread.arm("retry-key-1")).toEqual({ alreadyQueued: false });
      expect(yield* thread.arm("retry-key-1")).toEqual({ alreadyQueued: true });
      expect(yield* thread.arm("another-key")).toEqual({ alreadyQueued: true });
      expect(thread.sent.map((entry) => entry.text)).toEqual(["/compact", "Compacted. Carry on."]);
    }),
  );

  it.effect("compacts again once the earlier /compact has run", () =>
    Effect.gen(function* () {
      const thread = fakeThread();
      yield* thread.arm("first-key-1");
      for (const entry of thread.sent) entry.status = "completed";
      expect(yield* thread.arm("second-key")).toEqual({ alreadyQueued: false });
      expect(thread.sent.filter((entry) => entry.text === "/compact")).toHaveLength(2);
    }),
  );
});
