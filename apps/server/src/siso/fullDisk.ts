// @effect-diagnostics nodeBuiltinImport:off -- patches the process's own stdout/stderr before Effect starts.
import * as NodeFs from "node:fs";

/** SISO: a full disk must not kill the server (Agent Zero, 15 Oct: the disk hit 0 bytes free and SISO Code crashed
    five times in eight minutes). Under launchd stdout and stderr are files; Node writes them synchronously and turns a
    failed write into an unhandled stream 'error', which ends the process. Here a log line that cannot be written is
    dropped, the stream stays open, and the first line written once there is room again says how many were lost.
    EPIPE is the same case for a pipe whose reader has gone away. */
const DROPPABLE = new Set(["ENOSPC", "EDQUOT", "EFBIG", "EPIPE"]);

export const guardStdioStream = (
  stream: NodeJS.WriteStream,
  writeSync: (fd: number, chunk: string | Buffer) => unknown = (fd, chunk) =>
    typeof chunk === "string" ? NodeFs.writeSync(fd, chunk) : NodeFs.writeSync(fd, chunk),
) => {
  let dropped = 0;
  const fileStream = stream as unknown as {
    fd?: unknown;
    _write?: (chunk: Buffer | string, encoding: string, callback: (error?: Error) => void) => void;
  };
  // A file (launchd's StandardOutPath) is a SyncWriteStream: write it here and keep it open on a full disk.
  if (typeof fileStream.fd === "number" && !stream.isTTY && typeof fileStream._write === "function") {
    const fd = fileStream.fd;
    fileStream._write = (chunk, _encoding, callback) => {
      try {
        if (dropped > 0) {
          writeSync(fd, `\n[siso] disk was full: ${dropped} log write(s) dropped\n`);
          dropped = 0;
        }
        writeSync(fd, chunk);
      } catch (error) {
        if (!DROPPABLE.has((error as NodeJS.ErrnoException).code ?? "")) return callback(error as Error);
        dropped += 1;
      }
      callback();
    };
  }
  // Pipes and anything else: a dropped write is not thrown.
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (DROPPABLE.has(error.code ?? "")) return;
    throw error;
  });
};

export const sisoSurviveFullDisk = () => {
  guardStdioStream(process.stdout);
  guardStdioStream(process.stderr);
};
