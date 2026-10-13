// SISO Code's door on the laptop (launchd com.siso.code-door, 127.0.0.1:5490). T3's web app is ~4,600 small files and
// the laptop is ~300 ms from the mini, so loading them through the tunnel left the splash up for minutes (13 Oct). The
// files come from a local copy of apps/web/dist (synced by sync-upstream.sh); everything else, the API and the websocket,
// goes to the mini's T3 server through the tunnel on 127.0.0.1:5489 over kept-alive connections.
import http from "node:http";
import net from "node:net";
import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const PORT = Number(process.env.DOOR_PORT ?? 5490);
const UP = { host: "127.0.0.1", port: Number(process.env.DOOR_UPSTREAM_PORT ?? 5489) };
const DIST = process.env.DOOR_DIST ?? path.join(os.homedir(), ".local/share/siso-code/web");
const TYPES = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};
const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });

function local(pathname) {
  if (pathname === "/" || pathname.includes("\0")) return null;
  const file = path.join(DIST, path.normalize(decodeURIComponent(pathname)));
  if (!file.startsWith(DIST + path.sep)) return null;
  try {
    const s = statSync(file);
    return s.isFile() ? { file, size: s.size } : null;
  } catch {
    return null;
  }
}

http
  .createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://door");
    const hit = req.method === "GET" || req.method === "HEAD" ? local(pathname) : null;
    if (hit) {
      res.writeHead(200, {
        "Content-Type": TYPES[path.extname(hit.file)] ?? "application/octet-stream",
        "Content-Length": hit.size,
        "Cache-Control": pathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      });
      if (req.method === "HEAD") return res.end();
      return createReadStream(hit.file).pipe(res);
    }
    const up = http.request(
      { ...UP, agent, method: req.method, path: req.url, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("SISO Code: the mini did not answer");
    });
    req.pipe(up);
  })
  .on("upgrade", (req, socket, head) => {
    const up = net.connect(UP, () => {
      up.write(
        `${req.method} ${req.url} HTTP/1.1\r\n` +
          Object.entries(req.headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join("\r\n") +
          "\r\n\r\n",
      );
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    const end = () => {
      up.destroy();
      socket.destroy();
    };
    up.on("error", end);
    socket.on("error", end);
  })
  .listen(PORT, "127.0.0.1", () =>
    console.log(`door on 127.0.0.1:${PORT}, files ${DIST}, rest to ${UP.host}:${UP.port}`),
  );
