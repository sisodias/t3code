import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProcessRunner } from "../processRunner.ts";

export const deferredMessage =
  "Background launch deferred by host capacity. Retry when disk and memory are available.";

export const LaunchAdmission = Context.Reference<Effect.Effect<boolean>>(
  "t3/process/LaunchAdmission",
  { defaultValue: () => Effect.succeed(true) },
);

function ready(raw: string) {
  try {
    const result: unknown = JSON.parse(raw);
    if (typeof result !== "object" || result === null) return false;
    if ("ok" in result && result.ok !== true) return false;
    const data = "data" in result ? result.data : result;
    if (typeof data !== "object" || data === null) return false;
    for (const key of [
      "state",
      "decision",
      "pressure_level",
      "disk",
      "ram",
      "disk_state",
      "ram_state",
    ]) {
      const value: unknown = Reflect.get(data, key);
      const state =
        typeof value === "object" && value !== null && "state" in value ? value.state : value;
      if (
        typeof state === "string" &&
        ["hold", "emergency", "defer", "reduce", "unknown", "deny"].includes(state.toLowerCase())
      )
        return false;
    }
    return (
      ("decision" in data && ["ready", "allow", "admit"].includes(String(data.decision))) ||
      ("state" in data && data.state === "ready") ||
      ("allowed" in data && data.allowed === true)
    );
  } catch {
    return false;
  }
}

export const layer = Layer.effect(
  LaunchAdmission,
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const runner = yield* ProcessRunner;
    if (env.T3_BACKGROUND_ADMISSION_BYPASS === "1") return Effect.succeed(true);
    const checks = [];
    for (const name of ["siso-agent-admit", "siso-disk"]) {
      const command = yield* resolveCommandPath(name);
      if (command === null) continue;
      checks.push(
        runner
          .run({
            command,
            args: name === "siso-disk" ? ["capacity", "--json"] : ["--json"],
            timeout: "2 seconds",
            maxOutputBytes: 16384,
            env,
          })
          .pipe(
            Effect.map((result) => result.code === 0 && ready(result.stdout)),
            Effect.orElseSucceed(() => false),
          ),
      );
    }
    return Effect.all(checks, { concurrency: 2 }).pipe(
      Effect.map((results) => results.every(Boolean)),
    );
  }),
);
