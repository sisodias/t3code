import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FleetMachine, FleetThread } from "./fleet.logic";
import { linkedMachineIcons, linkedSidebarRows } from "./linkedSidebar.logic";

const laptop = EnvironmentId.make("environment-laptop");
const mini = EnvironmentId.make("environment-mini");
const eric = EnvironmentId.make("environment-eric");

const thread = (
  environmentId: EnvironmentId,
  id: string,
  fields: Partial<FleetThread> = {},
): FleetThread => ({
  environmentId,
  threadId: ThreadId.make(id),
  title: id,
  attention: null,
  helperAttention: null,
  activity: "idle",
  plan: null,
  model: null,
  parentThreadId: null,
  relationship: null,
  delegatedFrom: null,
  pinned: false,
  settled: false,
  backgroundTaskCount: 0,
  updatedAt: "2026-12-02T09:00:00.000Z",
  line: null,
  ...fields,
});

const linked = (
  environmentId: EnvironmentId,
  label: string,
  threads: FleetThread[],
  state: FleetMachine["state"] = "ready",
): FleetMachine => ({
  environmentId,
  label,
  reach: { kind: "linked", viaEnvironmentId: laptop },
  state,
  error: null,
  threads,
});

describe("linkedSidebarRows", () => {
  it("lists every linked machine's pinned and unsettled top-level threads, labelled", () => {
    const rows = linkedSidebarRows([
      {
        environmentId: laptop,
        label: "laptop",
        reach: { kind: "connected" },
        state: "ready",
        error: null,
        threads: [thread(laptop, "local")],
      },
      linked(mini, "Shaan's Mac mini", [
        thread(mini, "owner", { updatedAt: "2026-12-02T10:00:00.000Z" }),
        thread(mini, "done", { settled: true }),
        thread(mini, "kept", { settled: true, pinned: true }),
        thread(mini, "helper", {
          parentThreadId: ThreadId.make("owner"),
          relationship: "subagent",
        }),
        thread(mini, "job", {
          delegatedFrom: { environmentId: laptop, threadId: ThreadId.make("a0") },
        }),
      ]),
      linked(eric, "Mac mini của Trần", [thread(eric, "eric-owner")]),
    ]);
    expect(
      rows.map((row) => [row.thread.threadId, row.machineLabel, row.viaEnvironmentId]),
    ).toEqual([
      ["kept", "Shaan's Mac mini", laptop],
      ["owner", "Shaan's Mac mini", laptop],
      ["eric-owner", "Mac mini của Trần", laptop],
    ]);
  });

  it("leaves out machines that are loading or unreachable", () => {
    expect(linkedSidebarRows([linked(mini, "mini", [thread(mini, "a")], "unreachable")])).toEqual(
      [],
    );
  });
});

describe("linkedMachineIcons", () => {
  it("gives every linked machine one icon with a live dot, its chats kept behind it", () => {
    const icons = linkedMachineIcons([
      {
        environmentId: laptop,
        label: "laptop",
        reach: { kind: "connected" },
        state: "ready",
        error: null,
        threads: [thread(laptop, "local", { activity: "working" })],
      },
      linked(mini, "Shaan’s Mac mini", [
        thread(mini, "agent-zero", { activity: "working" }),
        thread(mini, "asks", {
          parentThreadId: ThreadId.make("agent-zero"),
          attention: "question",
        }),
      ]),
      linked(eric, "Mac mini của Trần", [thread(eric, "eric-owner", { attention: "approval" })]),
      linked(EnvironmentId.make("environment-cam"), "Camron’s MacBook Pro", [], "unreachable"),
    ]);
    expect(
      icons.map((icon) => [
        icon.label,
        icon.initials,
        icon.dot,
        icon.rows.map((row) => row.thread.threadId),
      ]),
    ).toEqual([
      ["Shaan’s Mac mini", "SM", "working", ["agent-zero"]],
      ["Mac mini của Trần", "MM", "attention", ["eric-owner"]],
      ["Camron’s MacBook Pro", "CM", "offline", []],
    ]);
  });
});
