import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "@effect/vitest";

import { guardStdioStream } from "./fullDisk.ts";

const errno = (code: string) => Object.assign(new Error(code), { code });

const makeStdio = (writeSync: (fd: number, chunk: string | Buffer) => unknown) => {
  const stream = Object.assign(new EventEmitter(), {
    fd: 1,
    isTTY: false,
    _write: (_chunk: Buffer | string, _encoding: string, _callback: (error?: Error) => void) => {},
  });
  guardStdioStream(stream as unknown as NodeJS.WriteStream, writeSync);
  return stream;
};

const writeLine = (stream: EventEmitter, chunk: string) => {
  const callback = vi.fn();
  (
    stream as unknown as {
      _write: (chunk: string, encoding: string, callback: (error?: Error) => void) => void;
    }
  )._write(chunk, "utf8", callback);
  return callback;
};

describe("guardStdioStream", () => {
  it("drops lines that hit a full disk and reports the loss once there is room", () => {
    const failures = [errno("ENOSPC"), errno("ENOSPC")];
    const written: string[] = [];
    const stream = makeStdio((_fd, chunk) => {
      const failure = failures.shift();
      if (failure) throw failure;
      written.push(String(chunk));
    });

    expect(writeLine(stream, "lost one\n")).toHaveBeenCalledWith();
    expect(writeLine(stream, "lost two\n")).toHaveBeenCalledWith();
    expect(writeLine(stream, "kept\n")).toHaveBeenCalledWith();
    expect(written).toEqual(["\n[siso] disk was full: 2 log write(s) dropped\n", "kept\n"]);
  });

  it("passes write errors that are not disk-full to the caller", () => {
    const stream = makeStdio(() => {
      throw errno("EIO");
    });
    expect(writeLine(stream, "line\n")).toHaveBeenCalledWith(
      expect.objectContaining({ code: "EIO" }),
    );
  });

  it("does not throw on a broken pipe or a full-disk stream error", () => {
    const stream = makeStdio(() => undefined);
    expect(() => stream.emit("error", errno("EPIPE"))).not.toThrow();
    expect(() => stream.emit("error", errno("ENOSPC"))).not.toThrow();
  });

  it("still throws on an unexpected stream error", () => {
    const stream = makeStdio(() => undefined);
    expect(() => stream.emit("error", errno("EACCES"))).toThrow("EACCES");
  });
});
