import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  MessageId,
  RunId,
  type ScopedThreadRef,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { makeThreadProjectionFixture } from "../test-fixtures";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createRunningThreadKeepAliveAtom } from "./threads";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

type Status = "running" | "starting" | "preparing" | "queued" | "waiting" | "idle";
function shell(id: string, status: Status | null) {
  return { id: ThreadId.make(id), status: status ?? "idle" } satisfies Pick<
    OrchestrationV2ThreadShell,
    "id" | "status"
  >;
}
function detail(id: string, status: Status, overrides: Partial<EnvironmentThreadState> = {}) {
  const projection = makeThreadProjectionFixture();
  const threadId = ThreadId.make(id);
  const thread = {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs:
      status === "idle"
        ? []
        : [
            {
              id: RunId.make(`run-${id}`),
              threadId,
              ordinal: 1,
              providerInstanceId: projection.thread.providerInstanceId,
              modelSelection: projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make(`message-${id}`),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: projection.updatedAt,
              startedAt: null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
  };
  return AsyncResult.success<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(thread),
    ...overrides,
  });
}

function makeHarness() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const environmentIds = Atom.make<ReadonlyArray<EnvironmentId>>([LOCAL, REMOTE]).pipe(
    Atom.keepAlive,
  );
  const threads = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<ReturnType<typeof shell>>>([]).pipe(Atom.keepAlive),
  );
  const keys = new Set<string>();
  const states = Atom.family((_key: string) =>
    Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
      AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
    ),
  );
  const stateAtom = (environmentId: EnvironmentId, threadId: string) => {
    const key = `${environmentId}:${threadId}`;
    keys.add(key);
    return states(key);
  };
  const openThread = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);
  const keepAlive = createRunningThreadKeepAliveAtom({
    openThreadAtom: openThread,
    environmentIdsAtom: environmentIds,
    threadsAtom: threads,
    stateAtom,
  });
  registry.mount(keepAlive);
  return {
    registry,
    open: (environmentId: EnvironmentId, id: string) =>
      registry.set(openThread, { environmentId, threadId: ThreadId.make(id) }),
    close: () => registry.set(openThread, null),
    environmentIds,
    threads,
    stateAtom,
    keepAlive,
    openStreams: () => {
      flush();
      return [...keys].filter((key) => registry.getNodes().has(states(key))).toSorted();
    },
  };
}

describe("createRunningThreadKeepAliveAtom", () => {
  it("mounts only the open detail among three running threads", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [
      shell("a", "running"),
      shell("b", "running"),
      shell("c", "running"),
    ]);
    h.registry.set(h.threads(REMOTE), [shell("a", "running")]);
    expect(h.openStreams()).toEqual([]);
    h.open(LOCAL, "b");
    expect(h.openStreams()).toEqual(["local:b"]);
    const live = detail("b", "running");
    h.registry.set(h.stateAtom(LOCAL, "b"), live);
    const kept = h.registry.get(h.keepAlive);
    h.registry.set(h.threads(LOCAL), [shell("a", "idle"), shell("b", "running")]);
    expect(h.registry.get(h.keepAlive)).toBe(kept);
    expect(h.openStreams()).toEqual(["local:b"]);
    expect(h.registry.get(h.stateAtom(LOCAL, "b"))).toBe(live);
  });

  it("releases a running detail immediately when navigating to another environment or away", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running")]);
    h.registry.set(h.threads(REMOTE), [shell("a", "running")]);
    h.open(LOCAL, "a");
    expect(h.openStreams()).toEqual(["local:a"]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.open(REMOTE, "a");
    expect(h.openStreams()).toEqual(["remote:a"]);
    h.close();
    expect(h.openStreams()).toEqual([]);
  });

  it("holds the open stopped thread until its detail is live and shows the stop", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running"), shell("b", "running")]);
    h.open(LOCAL, "a");
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.registry.set(h.threads(LOCAL), [shell("a", "idle"), shell("b", "idle")]);
    expect(h.openStreams()).toEqual(["local:a"]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "idle", { status: "synchronizing" }));
    expect(h.openStreams()).toEqual(["local:a"]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "idle"));
    expect(h.openStreams()).toEqual([]);
  });

  it("releases a stopping detail when navigating away before it catches up", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running")]);
    h.open(LOCAL, "a");
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.registry.set(h.threads(LOCAL), [shell("a", "idle")]);
    expect(h.openStreams()).toEqual(["local:a"]);
    h.close();
    expect(h.openStreams()).toEqual([]);
  });

  it.each(["preparing", "queued", "starting", "running"] as const)(
    "keeps the open %s thread",
    (status) => {
      const h = makeHarness();
      h.registry.set(h.threads(LOCAL), [shell("a", status), shell("b", status)]);
      h.open(LOCAL, "a");
      expect(h.openStreams()).toEqual(["local:a"]);
    },
  );

  it("releases stopped details with errors or deletion", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running")]);
    h.open(LOCAL, "a");
    h.registry.set(
      h.stateAtom(LOCAL, "a"),
      detail("a", "running", { error: Option.some("Could not sync.") }),
    );
    h.registry.set(h.threads(LOCAL), [shell("a", "idle")]);
    expect(h.openStreams()).toEqual([]);
    h.registry.set(h.threads(LOCAL), [shell("a", "running")]);
    expect(h.openStreams()).toEqual(["local:a"]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running", { status: "deleted" }));
    h.registry.set(h.threads(LOCAL), []);
    expect(h.openStreams()).toEqual([]);
  });

  it("releases details in disabled environments and reopens on connection", () => {
    const h = makeHarness();
    h.registry.set(h.environmentIds, [LOCAL]);
    h.registry.set(h.threads(REMOTE), [shell("d", "running")]);
    h.open(REMOTE, "d");
    expect(h.openStreams()).toEqual([]);
    h.registry.set(h.environmentIds, [LOCAL, REMOTE]);
    expect(h.openStreams()).toEqual(["remote:d"]);
    h.registry.set(h.environmentIds, [LOCAL]);
    expect(h.openStreams()).toEqual([]);
  });
});
