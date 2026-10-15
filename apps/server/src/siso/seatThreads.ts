// @effect-diagnostics nodeBuiltinImport:off -- a small JSON file Agent Base writes on this machine.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

/** SISO: owner seats (Agent Zero, MUSIC, OPERATOR...) are the threads in Agent Base's t3-seats.json. A seat never
    settles by itself: not by the inactivity or pull-request sweep, and not by an agent's settle call (Agent Zero,
    15 Oct: MUSIC settled the second its turn completed and Shaan thought it had died). Shaan settles a seat by hand. */
const seatsFile = () =>
  process.env.SISO_SEATS_FILE ??
  NodePath.join(NodeOs.homedir(), ".local/state/agent-base/t3-seats.json");

let cache: { file: string; mtimeMs: number; threads: ReadonlySet<string> } | null = null;

/** Seat thread ids, re-read when the file changes. */
export const sisoSeatThreadIds = (): ReadonlySet<string> => {
  try {
    const file = seatsFile();
    const mtimeMs = NodeFs.statSync(file).mtimeMs;
    if (cache?.file === file && cache.mtimeMs === mtimeMs) return cache.threads;
    const seats = JSON.parse(NodeFs.readFileSync(file, "utf8")) as Record<
      string,
      { thread?: unknown } | null
    >;
    const threads = new Set(
      Object.values(seats).flatMap((seat) =>
        typeof seat?.thread === "string" && seat.thread ? [seat.thread] : [],
      ),
    );
    cache = { file, mtimeMs, threads };
    return threads;
  } catch {
    return cache?.threads ?? new Set();
  }
};

export const isSisoSeatThread = (threadId: string) => sisoSeatThreadIds().has(threadId);

/** Command ids of the crash resume (apps/server/src/siso/crashResume.ts), which may also continue a turn the crash
    left `failed`; the orchestrator recognises them by this prefix. */
export const SISO_CRASH_RESUME_COMMAND_PREFIX = "command:siso-crash-resume:";
