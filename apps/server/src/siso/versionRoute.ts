// @effect-diagnostics nodeBuiltinImport:off -- a detached child that must outlive this server (launchd restarts it).
// @effect-diagnostics globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthEnvironmentMaintainScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: the sidebar's version chip. GET says which laptop build is installed (the TAG file siso/install-laptop.sh
    writes beside dist/), how many commits main is ahead of it, and the last update's progress (update-status.json,
    written by siso/update.sh at each step). POST runs siso/update.sh detached (its own session, so the launchd restart
    it ends with does not take it down); the chip follows the status and reloads once the new build answers. A dev
    server has no TAG, so the chip stays hidden there. */
export const SISO_VERSION_PATH = "/api/siso/version";
export const SISO_UPDATE_PATH = "/api/siso/update";
const REPO =
  process.env.SISO_CODE_REPO ??
  NodePath.join(NodeOS.homedir(), "SISO_Workspace/SISO_Agency/apps/siso-internal-labs/siso-code");
// SISO_CODE_STATE moves these for a headless test server (siso/update.sh reads the same variable).
const STATE =
  process.env.SISO_CODE_STATE ?? NodePath.join(NodeOS.homedir(), ".local/state/siso-code");
const LOG = NodePath.join(STATE, "update.log");
const STATUS = NodePath.join(STATE, "update-status.json");

export type SisoUpdateStatus = {
  readonly state: "running" | "done" | "failed";
  readonly phase: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly startedAt: number;
  readonly at: number;
  readonly detail: string | null;
};

/** Marks a fresh run as starting, unless one is running (a status stuck on running for 40 minutes is a dead run). */
const markStarting = () => {
  const running = readStatus();
  const now = Date.now();
  if (running?.state === "running" && now - running.at < 40 * 60_000) return;
  const status: SisoUpdateStatus = {
    state: "running",
    phase: "starting",
    from: installedTag(),
    to: null,
    startedAt: now,
    at: now,
    detail: null,
  };
  NodeFS.writeFileSync(STATUS, JSON.stringify(status));
};

const readStatus = (): SisoUpdateStatus | null => {
  try {
    return JSON.parse(NodeFS.readFileSync(STATUS, "utf8")) as SisoUpdateStatus;
  } catch {
    return null;
  }
};
const GH_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

const installedTag = () => {
  try {
    const entry = process.argv[1] ?? "";
    return (
      NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "..", "TAG"), "utf8").trim() ||
      null
    );
  } catch {
    return null;
  }
};

let behind: { sha: string; at: number; value: number | null } | null = null;
const behindMain = (sha: string) =>
  Effect.promise<number | null>(
    () =>
      new Promise((resolve) => {
        if (behind && behind.sha === sha && Date.now() - behind.at < 5 * 60_000) {
          return resolve(behind.value);
        }
        NodeChildProcess.execFile(
          "gh",
          ["api", `repos/sisodias/siso-code/compare/${sha}...main`, "--jq", ".ahead_by"],
          {
            env: { ...process.env, PATH: `${GH_PATH}:${process.env.PATH ?? ""}` },
            timeout: 15_000,
          },
          (error, stdout) => {
            const value = error ? null : Number(stdout.trim());
            behind = { sha, at: Date.now(), value: Number.isFinite(value) ? value : null };
            resolve(behind.value);
          },
        );
      }),
  );

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

const signedIn = (scope: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    return session._tag === "Some" && session.value.scopes.includes(scope as never);
  });

export const layerSisoVersionRoute = HttpRouter.add(
  "GET",
  SISO_VERSION_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationReadScope)))
      return reply(401, { error: "Not signed in." });
    const tag = installedTag();
    const sha = tag?.replace(/^laptop-/, "") ?? null;
    return reply(200, {
      tag,
      sha,
      behind: sha ? yield* behindMain(sha) : null,
      update: readStatus(),
    });
  }),
);

export const layerSisoUpdateRoute = HttpRouter.add(
  "POST",
  SISO_UPDATE_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthEnvironmentMaintainScope))) {
      return reply(403, { error: "Updating needs the maintain permission." });
    }
    if (!installedTag()) return reply(409, { error: "Not a laptop build." });
    // An update restarts SISO Code and cuts every running turn: with agents mid-turn the first click only says how
    // many, and a second click (?force=1) goes ahead. The same rule as siso/install-laptop.sh, minus the wait.
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (new URL(request.url, "http://local").searchParams.get("force") !== "1") {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ busy: number }>`
        SELECT count(*) AS busy FROM orchestration_v2_projection_runs r
        JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
        WHERE r.status IN ('preparing', 'starting', 'running', 'waiting')
          AND t.archived_at IS NULL AND t.deleted_at IS NULL
      `.pipe(Effect.orElseSucceed(() => [{ busy: 0 }]));
      const busy = rows[0]?.busy ?? 0;
      if (busy > 0)
        return reply(409, { busy, error: `${busy} agent turn(s) running; updating cuts them.` });
    }
    NodeFS.mkdirSync(NodePath.dirname(LOG), { recursive: true });
    markStarting();
    const out = NodeFS.openSync(LOG, "a");
    NodeChildProcess.spawn("/bin/zsh", [NodePath.join(REPO, "siso/update.sh")], {
      detached: true,
      stdio: ["ignore", out, out],
    }).unref();
    behind = null;
    return reply(202, { started: true, log: LOG });
  }),
);
