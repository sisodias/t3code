import "~/index.css";

import { EnvironmentId, type PeerLinkThreadSummary, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { type FleetMachine, fleetThreadFromLinked } from "./fleet.logic";

const state = vi.hoisted(() => ({ machines: [] as ReadonlyArray<FleetMachine> }));
vi.mock("./useFleet", () => ({ useFleetMachines: () => state.machines }));

import { LinkedMachineButtons } from "./LinkedMachinesSidebar";

const NOW = "2026-12-04T04:20:00.000Z";
const laptop = EnvironmentId.make("environment-laptop");
const mini = EnvironmentId.make("environment-mini");
const tran = EnvironmentId.make("environment-tran");
const camron = EnvironmentId.make("environment-camron");

const listed = (env: EnvironmentId, id: string, fields: Partial<PeerLinkThreadSummary> = {}) =>
  fleetThreadFromLinked(env, {
    threadId: ThreadId.make(id),
    title: id,
    projectId: null,
    status: "idle",
    providerInstanceId: "claude-team",
    model: "claude-opus-5-5",
    parentThreadId: null,
    relationshipToParent: null,
    delegatedFrom: null,
    pinned: false,
    settled: false,
    blockedOnThreadWait: false,
    backgroundTaskCount: 0,
    pendingRequestCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...fields,
  });

const machine = (
  environmentId: EnvironmentId,
  label: string,
  fields: Partial<FleetMachine> = {},
): FleetMachine => ({
  environmentId,
  label,
  reach: { kind: "linked", viaEnvironmentId: laptop },
  state: "ready",
  error: null,
  threads: [],
  ...fields,
});

it("shows other machines as header buttons whose chats appear on hover", async () => {
  await page.viewport(320, 520);
  state.machines = [
    machine(mini, "Shaan’s Mac mini", {
      threads: [
        listed(mini, "HALO · lead", { pinned: true, status: "running" }),
        listed(mini, "HALO · checker"),
      ],
    }),
    machine(tran, "Mac mini của Trần", {
      threads: [listed(tran, "ERIC · Đông A co-founder", { pinned: true, pendingRequestCount: 1 })],
    }),
    machine(camron, "Camron’s MacBook Pro", { state: "unreachable" }),
  ];
  await using screen = await render(<LinkedMachineButtons onBackdrop={false} />);

  const buttons = screen.getByTestId("sidebar-linked-machines").getByRole("button");
  expect(buttons.elements()).toHaveLength(3);
  await expect.element(screen.getByText("HALO · lead")).not.toBeInTheDocument();

  const miniButton = screen.getByRole("button", { name: "Shaan’s Mac mini, working" });
  await miniButton.hover();
  await expect.element(screen.getByRole("button", { name: /HALO · lead/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /HALO · checker/ })).toBeVisible();
  await expect
    .element(
      screen.getByRole("button", { name: /HALO · lead/ }).getByRole("img", { name: "working" }),
    )
    .toBeInTheDocument();

  await screen.getByRole("button", { name: "Mac mini của Trần, waiting on you" }).click();
  await expect.element(screen.getByText("ERIC · Đông A co-founder")).toBeVisible();

  await screen.getByRole("button", { name: "Camron’s MacBook Pro, not reachable" }).click();
  await expect.element(screen.getByText("Not reachable right now.")).toBeVisible();
});
