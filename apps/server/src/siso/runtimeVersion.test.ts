// @effect-diagnostics nodeBuiltinImport:off -- isolated filesystem fixture for the startup identity receipt.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { captureRuntimeVersion } from "./runtimeVersion.ts";

describe("running release identity", () => {
  it("stays bound to the process when the staged TAG is replaced", () => {
    const root = mkdtempSync(join(tmpdir(), ".siso-ephemeral-runtime-version-"));
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(root, "TAG"), "laptop-11111111");
    const state = join(root, "state");
    const first = captureRuntimeVersion(join(dist, "bin.mjs"), state, 101, 1000);
    writeFileSync(join(root, "TAG"), "laptop-22222222");
    expect(first.tag).toBe("laptop-11111111");
    expect(JSON.parse(readFileSync(join(state, "runtime-version.json"), "utf8"))).toEqual(first);
    const restarted = captureRuntimeVersion(join(dist, "bin.mjs"), state, 102, 2000);
    expect(restarted).toEqual({ tag: "laptop-22222222", pid: 102, startedAt: 2000 });
  });

  it("does not invent a release identity for a development entrypoint", () => {
    const root = mkdtempSync(join(tmpdir(), ".siso-ephemeral-runtime-dev-"));
    expect(captureRuntimeVersion(join(root, "dist", "bin.mjs"), root, 101, 1000).tag).toBeNull();
  });
});
