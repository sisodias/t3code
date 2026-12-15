import { AgentScope } from "@t3tools/shared/AgentScope";
import type { PtyProcess } from "@t3tools/shared/PtyAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProcessRunner } from "../processRunner.ts";

interface Job {
  readonly unit: string | undefined;
  readonly children: Map<number, string>;
  running: boolean;
}

export const WorktreeProcesses = Context.Reference<{
  track: (root: string, child: PtyProcess, unit: string | undefined) => Effect.Effect<void>;
  observe: (child: PtyProcess, pids: readonly number[]) => Effect.Effect<void>;
  reap: (root: string) => Effect.Effect<void>;
}>("t3/process/WorktreeProcesses", {
  defaultValue: () => ({
    track: () => Effect.void,
    observe: () => Effect.void,
    reap: () => Effect.void,
  }),
});

function stopIfAlive(stop: () => void) {
  try {
    stop();
  } catch {
    /* Already exited. */
  }
}

export const layer = Layer.effect(
  WorktreeProcesses,
  Effect.gen(function* () {
    const scopes = yield* AgentScope;
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* ProcessRunner;
    const jobs = new Map<string, Map<PtyProcess, Job>>();
    const byChild = new WeakMap<PtyProcess, Job>();
    // Without a native scope, remember only descendants seen while the captured PTY was alive.
    const table = runner
      .run({
        command: "ps",
        args: ["-A", "-o", "pid=,ppid=,lstart="],
        env: { LC_ALL: "C", TZ: "UTC0" },
        timeout: "2 seconds",
      })
      .pipe(
        Effect.map(({ stdout, code }) => {
          const rows = new Map<number, { parent: number; start: string }>();
          if (code === 0)
            for (const line of stdout.split("\n")) {
              const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
              if (match) rows.set(Number(match[1]), { parent: Number(match[2]), start: match[3]! });
            }
          return rows;
        }),
        Effect.orElseSucceed(() => new Map<number, { parent: number; start: string }>()),
      );

    return WorktreeProcesses.of({
      track: Effect.fn("WorktreeProcesses.track")(function* (root, child, unit) {
        if (
          !Number.isSafeInteger(child.pid) ||
          child.pid <= 1 ||
          child.pid === process.pid ||
          child.pid === process.ppid
        )
          return;
        const key = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
        const group = jobs.get(key) ?? new Map<PtyProcess, Job>();
        jobs.set(key, group);
        const job: Job = { unit, running: true, children: new Map() };
        group.set(child, job);
        byChild.set(child, job);
        if (unit) yield* scopes.hold(unit, child.pid);
        child.onExit(() => {
          job.running = false;
          if (!unit && job.children.size === 0) {
            group.delete(child);
            if (group.size === 0 && jobs.get(key) === group) jobs.delete(key);
          }
        });
      }),
      observe: Effect.fn("WorktreeProcesses.observe")(function* (child, pids) {
        const job = byChild.get(child);
        if (
          !job?.running ||
          job.unit ||
          !pids.some((pid) => pid !== child.pid && !job.children.has(pid))
        )
          return;
        const rows = yield* table;
        if (!job.running) return;
        for (const pid of pids) {
          const row = rows.get(pid);
          if (!row || pid === child.pid) continue;
          const seen = new Set<number>();
          let parent = row.parent;
          while (parent > 1 && !seen.has(parent)) {
            if (parent === child.pid) {
              job.children.set(pid, row.start);
              break;
            }
            seen.add(parent);
            parent = rows.get(parent)?.parent ?? 0;
          }
        }
      }),
      reap: Effect.fn("WorktreeProcesses.reap")(function* (root) {
        const group = jobs.get(root);
        if (!group) return;
        jobs.delete(root);
        for (const [child, job] of group) {
          if (job.unit) {
            yield* scopes.stop(job.unit);
            continue;
          }
          if (job.children.size > 0) {
            const rows = yield* table;
            for (const [pid, start] of job.children) {
              if (
                pid <= 1 ||
                pid === process.pid ||
                pid === process.ppid ||
                rows.get(pid)?.start !== start
              )
                continue;
              stopIfAlive(() => process.kill(pid, "SIGKILL"));
            }
          }
          if (job.running) {
            stopIfAlive(() => child.kill());
          }
        }
      }),
    });
  }),
);
