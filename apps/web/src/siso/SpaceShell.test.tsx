import { act, useContext, useState } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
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
let renderer: ReactTestRenderer;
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
  vi.stubGlobal("window", { matchMedia: () => query });
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  localStorage.setItem(
    "siso.spaces.v1",
    JSON.stringify({ space: "", secondary: scopedThreadKey(secondary), last: {} }),
  );
});
afterEach(async () => {
  await act(() => renderer.unmount());
  resize = undefined;
  vi.unstubAllGlobals();
});
it("follows keyboard focus across environments and restores primary when the split disappears", async () => {
  await act(() => {
    renderer = create(<Harness />);
  });
  expect(renderer.root.findByType("output").children.join("")).toBe(scopedThreadKey(primary));
  await act(() =>
    renderer.root.findAllByProps({ className: "siso-spaces__pane" })[1]!.props.onFocusCapture(),
  );
  expect(renderer.root.findByType("output").children.join("")).toBe(scopedThreadKey(secondary));
  await act(() => resize?.({ matches: false }));
  expect(renderer.root.findByType("output").children.join("")).toBe(scopedThreadKey(primary));
  expect(renderer.root.findAllByProps({ className: "siso-spaces__pane" })).toHaveLength(1);
  await act(() => renderer.update(<Harness mounted={false} />));
  expect(renderer.root.findByType("output").children.join("")).toBe("none");
});
it("restores primary when the selected secondary thread is cleared", async () => {
  await act(() => {
    renderer = create(<Harness />);
  });
  await act(() =>
    renderer.root.findAllByProps({ className: "siso-spaces__pane" })[1]!.props.onFocusCapture(),
  );
  expect(renderer.root.findByType("output").children.join("")).toBe(scopedThreadKey(secondary));
  await act(() => renderer.root.findByType("select").props.onChange({ target: { value: "" } }));
  expect(renderer.root.findByType("output").children.join("")).toBe(scopedThreadKey(primary));
});
