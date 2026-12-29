// oxlint-disable effecttsgo/node-builtin-import -- runs before `vp i`, so only Node built-ins exist.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type CowHydrateMethod = "siso-wt-cow" | "cp-reflink";

export type CowHydrateResult =
  | {
      readonly hydrated: true;
      readonly method: CowHydrateMethod;
      readonly durationMs: number;
      readonly clonedDirs: ReadonlyArray<string>;
    }
  | {
      readonly hydrated: false;
      readonly reason:
        | "unsupported-platform"
        | "same-directory"
        | "missing-source"
        | "destination-exists"
        | "lockfile-mismatch"
        | "clone-failed";
    };

export type CowCommandRunner = (
  command: string,
  args: ReadonlyArray<string>,
) => Promise<{ readonly exitCode: number | null }>;

export interface CowHydrateOptions {
  readonly projectRoot: string;
  readonly worktree: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly runCommand?: CowCommandRunner;
  readonly isExecutable?: (filePath: string) => boolean;
}

const SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".next", ".turbo", "dist", "build", "out"]);
const MAX_WORKSPACE_SCAN_DEPTH = 4;

const defaultIsExecutable = (filePath: string): boolean => {
  try {
    NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const defaultRunCommand: CowCommandRunner = (command, args) =>
  new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.once("error", () => resolve({ exitCode: 1 }));
    child.once("close", (exitCode) => resolve({ exitCode }));
  });

const lstatOrUndefined = (filePath: string): NodeFS.Stats | undefined =>
  NodeFS.lstatSync(filePath, { throwIfNoEntry: false });

const isInsideDirectory = (root: string, target: string): boolean => {
  const relative = NodePath.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative);
};

export function resolveSisoWtCow(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly isExecutable?: (filePath: string) => boolean;
}): string | undefined {
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? NodeOS.homedir();
  const isExecutable = options?.isExecutable ?? defaultIsExecutable;
  const pathDirs = (env.PATH ?? "").split(NodePath.delimiter).filter(Boolean);
  const candidates = [
    ...pathDirs.map((dir) => NodePath.join(dir, "siso-wt-cow")),
    NodePath.join(homeDir, ".local", "bin", "siso-wt-cow"),
  ];
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

export function filesMatchSha256(sourcePath: string, targetPath: string): boolean {
  const sourceStat = lstatOrUndefined(sourcePath);
  const targetStat = lstatOrUndefined(targetPath);
  if (!sourceStat?.isFile() || !targetStat?.isFile()) return false;
  if (sourceStat.size !== targetStat.size) return false;
  const hashFile = (filePath: string) =>
    NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(filePath)).digest("hex");
  return hashFile(sourcePath) === hashFile(targetPath);
}

export function hasValidPnpmModules(nodeModulesDir: string): boolean {
  const dirStat = lstatOrUndefined(nodeModulesDir);
  if (!dirStat?.isDirectory()) return false;
  const manifestStat = lstatOrUndefined(NodePath.join(nodeModulesDir, ".modules.yaml"));
  return manifestStat?.isFile() === true;
}

/**
 * Finds real `node_modules` directories (never symlinks) under `root`, relative to `root`,
 * stopping at `MAX_WORKSPACE_SCAN_DEPTH` and skipping build outputs and `.git`.
 */
function findWorkspaceNodeModules(root: string): ReadonlyArray<string> {
  const found: string[] = [];
  const walk = (dir: string, relDir: string, depth: number) => {
    if (depth > MAX_WORKSPACE_SCAN_DEPTH) return;
    let entries: NodeFS.Dirent[];
    try {
      entries = NodeFS.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") {
        // Only clone real directories; reject symlinked node_modules to prevent escaping root.
        if (entry.isDirectory() && !entry.isSymbolicLink() && relDir !== "") {
          found.push(NodePath.join(relDir, "node_modules"));
        }
        continue;
      }
      if (SKIP_SCAN_DIRS.has(entry.name) || entry.isSymbolicLink() || !entry.isDirectory()) {
        continue;
      }
      walk(
        NodePath.join(dir, entry.name),
        relDir === "" ? entry.name : NodePath.join(relDir, entry.name),
        depth + 1,
      );
    }
  };
  walk(root, "", 0);
  return found.toSorted();
}

/**
 * Hydrates `<worktree>/node_modules` (and any workspace package `node_modules` directories)
 * from `<projectRoot>` on Linux using `siso-wt-cow --path-only` (when installed) or
 * `cp -a --reflink=auto` (CoW extents on Btrfs/XFS). Leaves macOS/Windows, mismatched lockfiles,
 * and pruned workspace checkouts untouched so callers run the normal install.
 */
export async function tryCowHydrateNodeModules(
  options: CowHydrateOptions,
): Promise<CowHydrateResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return { hydrated: false, reason: "unsupported-platform" };
  }

  const projectRoot = NodePath.resolve(options.projectRoot);
  const worktree = NodePath.resolve(options.worktree);
  if (projectRoot === worktree) {
    return { hydrated: false, reason: "same-directory" };
  }

  const srcRootModules = NodePath.join(projectRoot, "node_modules");
  const dstRootModules = NodePath.join(worktree, "node_modules");
  if (!isInsideDirectory(worktree, dstRootModules)) {
    return { hydrated: false, reason: "missing-source" };
  }
  if (!hasValidPnpmModules(srcRootModules)) {
    return { hydrated: false, reason: "missing-source" };
  }

  const workspaceModules = findWorkspaceNodeModules(projectRoot);
  // A pnpm workspace without any package-level node_modules is pruned/incomplete; let `vp i` run.
  if (
    lstatOrUndefined(NodePath.join(projectRoot, "pnpm-workspace.yaml"))?.isFile() &&
    workspaceModules.length === 0
  ) {
    return { hydrated: false, reason: "missing-source" };
  }

  const targets = ["node_modules", ...workspaceModules];
  for (const rel of targets) {
    const dst = NodePath.join(worktree, rel);
    if (!isInsideDirectory(worktree, dst)) {
      return { hydrated: false, reason: "missing-source" };
    }
    if (lstatOrUndefined(dst) !== undefined) {
      return { hydrated: false, reason: "destination-exists" };
    }
  }

  if (
    !filesMatchSha256(
      NodePath.join(projectRoot, "pnpm-lock.yaml"),
      NodePath.join(worktree, "pnpm-lock.yaml"),
    )
  ) {
    return { hydrated: false, reason: "lockfile-mismatch" };
  }

  const runCommand = options.runCommand ?? defaultRunCommand;
  const clearPath = (target: string) => {
    if (isInsideDirectory(worktree, target)) {
      NodeFS.rmSync(target, { recursive: true, force: true });
    }
  };

  const startedAt = Date.now();
  const sisoWtCow = resolveSisoWtCow({
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
    ...(options.isExecutable === undefined ? {} : { isExecutable: options.isExecutable }),
  });

  const cloneOne = async (
    src: string,
    dst: string,
    preferred: CowHydrateMethod | undefined,
  ): Promise<CowHydrateMethod | undefined> => {
    NodeFS.mkdirSync(NodePath.dirname(dst), { recursive: true });
    if (
      preferred !== "cp-reflink" &&
      sisoWtCow !== undefined &&
      !src.startsWith("-") &&
      !dst.startsWith("-")
    ) {
      const result = await runCommand(sisoWtCow, ["--path-only", src, dst]);
      if (result.exitCode === 0 && lstatOrUndefined(dst)?.isDirectory()) {
        return "siso-wt-cow";
      }
      clearPath(dst);
    }

    const cpResult = await runCommand("cp", ["-a", "--reflink=auto", "--", src, dst]);
    if (cpResult.exitCode === 0 && lstatOrUndefined(dst)?.isDirectory()) {
      return "cp-reflink";
    }
    clearPath(dst);
    return undefined;
  };

  const clonedTargets: string[] = [];
  let method: CowHydrateMethod | undefined;
  for (const rel of targets) {
    const src = NodePath.join(projectRoot, rel);
    const dst = NodePath.join(worktree, rel);
    const used = await cloneOne(src, dst, method);
    if (used === undefined || (rel === "node_modules" && !hasValidPnpmModules(dst))) {
      for (const created of [...clonedTargets, dst]) {
        clearPath(created);
      }
      return { hydrated: false, reason: "clone-failed" };
    }
    method ??= used;
    clonedTargets.push(dst);
  }

  return {
    hydrated: true,
    method: method ?? "cp-reflink",
    durationMs: Date.now() - startedAt,
    clonedDirs: targets,
  };
}
