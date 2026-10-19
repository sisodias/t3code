import { act, useContext, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { EnvironmentId, ThreadId, ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { SpaceShell } from "./SpaceShell";
import { SisoFocusedThreadScope, SisoSetFocusedThreadScope } from "./chatInputScope";

const primary = {
  environmentId: "primary" as EnvironmentId,
  threadId: "one" as ThreadId,
};
const secondary = {
  environmentId: "remote" as EnvironmentId,
  threadId: "two" as ThreadId,
};
vi.mock("../state/entities", () => ({
  useThreadShells: () => [{ environmentId: "remote", id: "two", title: "Second" }],
}));
vi.mock("./agentBase", () => ({ useAgentBase: () => ({ workspaces: [], agents: [] }) }));
vi.mock("./OrgTree", () => ({ useSeatHosts: () => [], useOpenAgent: () => () => {} }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("../components/ChatView", () => ({ default: () => <button>Secondary</button> }));
let root: Root;
let container: HTMLDivElement;
let resize: ((event: { matches: boolean }) => void) | undefined;
function Probe() {
  const ref = useContext(SisoFocusedThreadScope);
  return <output>{ref ? scopedThreadKey(ref) : "none"}</output>;
}
function Harness({ mounted = true }: { mounted?: boolean }) {
  const [focused, setFocused] = useState<ScopedThreadRef | null>(null);
  return (
    <SisoSetFocusedThreadScope.Provider value={setFocused}>
      <SisoFocusedThreadScope.Provider value={focused}>
        <Probe />
        {mounted && (
          <SpaceShell threadRef={primary}>
            <button>Primary</button>
          </SpaceShell>
        )}
      </SisoFocusedThreadScope.Provider>
    </SisoSetFocusedThreadScope.Provider>
  );
}
const focusedKey = () => container.querySelector("output")?.textContent;
const panes = () => container.querySelectorAll<HTMLElement>("[data-siso-space-pane]");
const focusPane = (index: number) =>
  act(async () => {
    panes()[index]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const query = {
    matches: true,
    addEventListener: (_: string, callback: typeof resize) => {
      resize = (event) => {
        query.matches = event.matches;
        callback?.(event);
      };
    },
    removeEventListener: () => {},
  };
  vi.spyOn(window, "matchMedia").mockReturnValue(query as unknown as MediaQueryList);
  localStorage.setItem(
    "siso.spaces.v1",
    JSON.stringify({ space: "", secondary: scopedThreadKey(secondary), last: {} }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.removeItem("siso.spaces.v1");
  resize = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("follows keyboard focus across environments and restores primary when the split disappears", async () => {
  await act(async () => root.render(<Harness />));
  expect(focusedKey()).toBe(scopedThreadKey(primary));
  await focusPane(1);
  expect(focusedKey()).toBe(scopedThreadKey(secondary));
  await act(async () => resize?.({ matches: false }));
  expect(focusedKey()).toBe(scopedThreadKey(primary));
  expect(panes()).toHaveLength(1);
  await act(async () => root.render(<Harness mounted={false} />));
  expect(focusedKey()).toBe("none");
});
it("restores primary when the selected secondary thread is cleared", async () => {
  await act(async () => root.render(<Harness />));
  await focusPane(1);
  expect(focusedKey()).toBe(scopedThreadKey(secondary));
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(focusedKey()).toBe(scopedThreadKey(primary));
});
