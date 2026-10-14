// @effect-diagnostics nodeBuiltinImport:off -- a detached child that must outlive this server (launchd restarts it).
// @effect-diagnostics globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthEnvironmentMaintainScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: the sidebar's version chip. GET says which laptop build is installed (the TAG file siso/install-laptop.sh
    writes beside dist/) and how many commits main is ahead of it; POST runs siso/update.sh detached (its own session, so
    the launchd restart it ends with does not take it down) and the page reloads once the new build answers. A dev server
    has no TAG, so the chip stays hidden there. */
export const SISO_VERSION_PATH = "/api/siso/version";
export const SISO_UPDATE_PATH = "/api/siso/update";
const REPO =
  process.env.SISO_CODE_REPO ??
  NodePath.join(NodeOS.homedir(), "SISO_Workspace/SISO_Agency/apps/siso-internal-labs/siso-code");
const LOG = NodePath.join(NodeOS.homedir(), ".local/state/siso-code/update.log");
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
    return reply(200, { tag, sha, behind: sha ? yield* behindMain(sha) : null });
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
    NodeFS.mkdirSync(NodePath.dirname(LOG), { recursive: true });
    const out = NodeFS.openSync(LOG, "a");
    NodeChildProcess.spawn("/bin/zsh", [NodePath.join(REPO, "siso/update.sh")], {
      detached: true,
      stdio: ["ignore", out, out],
    }).unref();
    behind = null;
    return reply(202, { started: true, log: LOG });
  }),
);
