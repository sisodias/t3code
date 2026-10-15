// @effect-diagnostics nodeBuiltinImport:off -- writes a throwaway seats file.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { isAutoSettlementCandidate } from "../orchestration-v2/ThreadSettlementService.ts";
import { isSisoSeatThread } from "./seatThreads.ts";

const NOW_MS = 1_800_000_000_000;

const writeSeats = (seats: unknown) => {
  const dir = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "siso-seats-"));
  const file = NodePath.join(dir, "t3-seats.json");
  NodeFs.writeFileSync(file, JSON.stringify(seats));
  process.env.SISO_SEATS_FILE = file;
};

describe("owner seats", () => {
  afterEach(() => {
    delete process.env.SISO_SEATS_FILE;
  });

  it("are the threads in t3-seats.json", () => {
    writeSeats({ MUSIC: { thread: "mcp:seat-music" }, ECOSYSTEM: { thread: null }, X: null });
    expect(isSisoSeatThread("mcp:seat-music")).toBe(true);
    expect(isSisoSeatThread("thread-1")).toBe(false);
  });

  it("are never automatic settlement candidates", () => {
    writeSeats({ MUSIC: { thread: "mcp:seat-music" } });
    const quiet = {
      archivedAt: null,
      settledOverride: null,
      pinnedAt: null,
      autoSettleDisabledAt: null,
      pendingRuntimeRequest: null,
      activityRunStatus: null,
      pendingBackgroundTasks: [],
      snoozedUntil: null,
    } as unknown as Parameters<typeof isAutoSettlementCandidate>[0];
    expect(
      isAutoSettlementCandidate({ ...quiet, id: ThreadId.make("mcp:seat-music") }, NOW_MS),
    ).toBe(false);
    expect(isAutoSettlementCandidate({ ...quiet, id: ThreadId.make("thread-1") }, NOW_MS)).toBe(
      true,
    );
  });
});
