// @effect-diagnostics nodeBuiltinImport:off -- process startup receipt for the local installer.
import * as Fs from "node:fs";
import * as Path from "node:path";

export function captureRuntimeVersion(
  entry: string,
  state: string,
  pid: number,
  startedAt: number,
) {
  let tag: string | null = null;
  try {
    const value = Fs.readFileSync(Path.join(Path.dirname(entry), "..", "TAG"), "utf8").trim();
    if (/^laptop-[0-9a-f]{7,40}$/.test(value)) tag = value;
  } catch {
    // Development runs have no release identity.
  }
  const identity = { tag, pid, startedAt };
  if (tag) {
    try {
      Fs.mkdirSync(state, { recursive: true, mode: 0o700 });
      const target = Path.join(state, "runtime-version.json");
      const temporary = `${target}.${pid}.tmp`;
      Fs.writeFileSync(temporary, JSON.stringify(identity), { mode: 0o600 });
      Fs.renameSync(temporary, target);
    } catch {
      // The app can run, but the installer cannot claim verified adoption without its receipt.
    }
  }
  return identity;
}
