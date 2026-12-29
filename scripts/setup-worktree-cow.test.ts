// oxlint-disable effecttsgo/node-builtin-import -- Tests pure Node setup script helpers.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { tryCowHydrateNodeModules } from "./setup-worktree-cow.ts";

const tempDirs: string[] = [];

function makeFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-setup-cow-test-"));
  tempDirs.push(root);
  const projectRoot = NodePath.join(root, "project");
  const worktree = NodePath.join(root, "worktree");
  NodeFS.mkdirSync(NodePath.join(projectRoot, "node_modules", ".pnpm", "pkg"), { recursive: true });
  NodeFS.mkdirSync(worktree, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(projectRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  NodeFS.writeFileSync(NodePath.join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  NodeFS.writeFileSync(NodePath.join(projectRoot, "node_modules", ".modules.yaml"), "{}\n");
  NodeFS.writeFileSync(
    NodePath.join(projectRoot, "node_modules", ".pnpm", "pkg", "index.js"),
    "export const ok = true;\n",
  );
  NodeFS.symlinkSync(
    ".pnpm/pkg",
    NodePath.join(projectRoot, "node_modules", "pkg"),
  );
  return { root, projectRoot, worktree };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    NodeFS.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("tryCowHydrateNodeModules", () => {
  it("skips hydration on macOS and Windows without invoking clone commands", async () => {
    const { projectRoot, worktree } = makeFixture();
    const calls: string[] = [];
    const runCommand = async (cmd: string) => {
      calls.push(cmd);
      return { exitCode: 0 };
    };

    expect(
      await tryCowHydrateNodeModules({ projectRoot, worktree, platform: "darwin", runCommand }),
    ).toEqual({ hydrated: false, reason: "unsupported-platform" });
    expect(
      await tryCowHydrateNodeModules({ projectRoot, worktree, platform: "win32", runCommand }),
    ).toEqual({ hydrated: false, reason: "unsupported-platform" });
    expect(calls).toEqual([]);
  });

  it("refuses to hydrate when lockfiles differ or source uses symlinks", async () => {
    const { projectRoot, worktree, root } = makeFixture();
    NodeFS.writeFileSync(NodePath.join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.1'\n");
    expect(
      await tryCowHydrateNodeModules({
        projectRoot,
        worktree,
        platform: "linux",
        isExecutable: () => false,
      }),
    ).toEqual({ hydrated: false, reason: "lockfile-mismatch" });

    // Replace node_modules with a symlink escaping the project root.
    const outside = NodePath.join(root, "outside");
    NodeFS.mkdirSync(outside);
    NodeFS.writeFileSync(NodePath.join(outside, ".modules.yaml"), "{}\n");
    NodeFS.rmSync(NodePath.join(projectRoot, "node_modules"), { recursive: true, force: true });
    NodeFS.symlinkSync(outside, NodePath.join(projectRoot, "node_modules"));
    NodeFS.writeFileSync(NodePath.join(worktree, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

    expect(
      await tryCowHydrateNodeModules({
        projectRoot,
        worktree,
        platform: "linux",
        isExecutable: () => false,
      }),
    ).toEqual({ hydrated: false, reason: "missing-source" });
  });

  it("prefers siso-wt-cow --path-only when installed and falls back to cp -a --reflink=auto", async () => {
    const { projectRoot, worktree } = makeFixture();
    const calls: Array<readonly [string, ReadonlyArray<string>]> = [];
    const sisoWtCow = "/mock/bin/siso-wt-cow";
    const result = await tryCowHydrateNodeModules({
      projectRoot,
      worktree,
      platform: "linux",
      env: { PATH: "/mock/bin" },
      isExecutable: (filePath) => filePath === sisoWtCow,
      runCommand: async (command, args) => {
        calls.push([command, args]);
        if (command === sisoWtCow) {
          NodeFS.mkdirSync(NodePath.join(worktree, "node_modules"), { recursive: true });
          return { exitCode: 1 };
        }
        // Partial directory from failed siso-wt-cow must be cleared first.
        expect(NodeFS.existsSync(NodePath.join(worktree, "node_modules"))).toBe(false);
        NodeFS.cpSync(
          NodePath.join(projectRoot, "node_modules"),
          NodePath.join(worktree, "node_modules"),
          { recursive: true, verbatimSymlinks: true },
        );
        return { exitCode: 0 };
      },
    });

    expect(result.hydrated).toBe(true);
    if (result.hydrated) expect(result.method).toBe("cp-reflink");
    expect(calls).toEqual([
      [
        sisoWtCow,
        [
          "--path-only",
          NodePath.join(projectRoot, "node_modules"),
          NodePath.join(worktree, "node_modules"),
        ],
      ],
      [
        "cp",
        [
          "-a",
          "--reflink=auto",
          "--",
          NodePath.join(projectRoot, "node_modules"),
          NodePath.join(worktree, "node_modules"),
        ],
      ],
    ]);
  });

  it("cleans up partial destination and reports clone-failed when cp -a --reflink=auto fails", async () => {
    const { projectRoot, worktree } = makeFixture();
    const result = await tryCowHydrateNodeModules({
      projectRoot,
      worktree,
      platform: "linux",
      isExecutable: () => false,
      runCommand: async () => {
        NodeFS.mkdirSync(NodePath.join(worktree, "node_modules"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(worktree, "node_modules", "partial"), "x");
        return { exitCode: 1 };
      },
    });

    expect(result).toEqual({ hydrated: false, reason: "clone-failed" });
    expect(NodeFS.existsSync(NodePath.join(worktree, "node_modules"))).toBe(false);
  });

  it.skipIf(process.platform !== "linux")(
    "hydrates a real node_modules fixture on Linux without mutating source or dereferencing symlinks",
    async () => {
      const { projectRoot, worktree } = makeFixture();
      const result = await tryCowHydrateNodeModules({
        projectRoot,
        worktree,
        platform: "linux",
        isExecutable: () => false,
      });

      expect(result.hydrated).toBe(true);
      if (result.hydrated) expect(result.method).toBe("cp-reflink");

      const clonedLink = NodePath.join(worktree, "node_modules", "pkg");
      expect(NodeFS.lstatSync(clonedLink).isSymbolicLink()).toBe(true);
      expect(NodeFS.readlinkSync(clonedLink)).toBe(".pnpm/pkg");

      const clonedFile = NodePath.join(worktree, "node_modules", ".pnpm", "pkg", "index.js");
      NodeFS.writeFileSync(clonedFile, "export const ok = false;\n");
      expect(
        NodeFS.readFileSync(
          NodePath.join(projectRoot, "node_modules", ".pnpm", "pkg", "index.js"),
          "utf8",
        ),
      ).toBe("export const ok = true;\n");
    },
  );

  it("refuses a pruned pnpm workspace lacking nested node_modules and clones them when present", async () => {
    const { projectRoot, worktree } = makeFixture();
    NodeFS.writeFileSync(
      NodePath.join(projectRoot, "pnpm-workspace.yaml"),
      "packages:\n  - packages/*\n",
    );
    expect(
      await tryCowHydrateNodeModules({
        projectRoot,
        worktree,
        platform: "linux",
        isExecutable: () => false,
      }),
    ).toEqual({ hydrated: false, reason: "missing-source" });

    // Populate a workspace package node_modules directory and verify both roots are cloned.
    const pkgModules = NodePath.join(projectRoot, "packages", "shared", "node_modules");
    NodeFS.mkdirSync(pkgModules, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(pkgModules, "index.js"), "export default 1;\n");
    NodeFS.mkdirSync(NodePath.join(worktree, "packages", "shared"), { recursive: true });

    const result = await tryCowHydrateNodeModules({
      projectRoot,
      worktree,
      platform: "linux",
      isExecutable: () => false,
    });
    expect(result.hydrated).toBe(true);
    if (result.hydrated) {
      expect(result.clonedDirs).toEqual(["node_modules", "packages/shared/node_modules"]);
    }
    expect(
      NodeFS.readFileSync(
        NodePath.join(worktree, "packages", "shared", "node_modules", "index.js"),
        "utf8",
      ),
    ).toBe("export default 1;\n");
  });
});
