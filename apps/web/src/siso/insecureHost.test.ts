import { describe, expect, it } from "vite-plus/test";

import { insecureHostHint } from "./insecureHost";

describe("insecureHostHint", () => {
  it("explains a plain-http tailnet host outside the desktop app", () => {
    expect(insecureHostHint("http://100.66.34.21:5490", { desktop: false })).toContain(
      "100.66.34.21:5490 is plain http",
    );
    expect(insecureHostHint("100.66.34.21:5490", { desktop: false })).toContain("plain http");
  });

  it("stays quiet for https, this machine, and the desktop app", () => {
    expect(insecureHostHint("https://mini.tail100d11.ts.net:5491", { desktop: false })).toBeNull();
    expect(insecureHostHint("http://127.0.0.1:5490", { desktop: false })).toBeNull();
    expect(insecureHostHint("http://localhost:3773", { desktop: false })).toBeNull();
    expect(insecureHostHint("http://100.66.34.21:5490", { desktop: true })).toBeNull();
  });
});
