import "~/index.css";

import { EnvironmentId, type PeerLinkThreadSummary, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { type FleetMachine, fleetThreadFromLinked } from "./fleet.logic";

const state = vi.hoisted(() => ({ machines: [] as ReadonlyArray<FleetMachine> }));
vi.mock("./useFleet", () => ({ useFleetMachines: () => state.machines }));

import { LinkedMachinesSidebar } from "./LinkedMachinesSidebar";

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

it("shows other machines as icons and their chats only once one is opened", async () => {
  await page.viewport(320, 520);
  state.machines = [
    machine(mini, "Shaan’s Mac mini", {
      threads: [
        listed(mini, "Agent Zero (Mini, Opus)", { pinned: true, status: "running" }),
        listed(mini, "paperclip"),
        listed(mini, "band one"),
        listed(mini, "band two"),
        listed(mini, "band three"),
      ],
    }),
    machine(tran, "Mac mini của Trần", {
      threads: [listed(tran, "ERIC · Đông A co-founder", { pinned: true, pendingRequestCount: 1 })],
    }),
    machine(camron, "Camron’s MacBook Pro", { state: "unreachable" }),
  ];
  const container = document.createElement("div");
  container.className = "w-64 bg-background pt-2 text-foreground";
  await using screen = await render(<LinkedMachinesSidebar />, { container });

  const toolbar = screen.getByRole("toolbar", { name: "Other machines" });
  expect(toolbar.getByRole("button").elements()).toHaveLength(3);
  await expect.element(screen.getByText("paperclip")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Agent Zero (Mini, Opus)")).not.toBeInTheDocument();

  await toolbar.getByRole("button", { name: /^Shaan’s Mac mini/ }).click();
  await expect.element(screen.getByText("Agent Zero (Mini, Opus)")).toBeVisible();
  await expect.element(screen.getByText("band three")).toBeVisible();

  await toolbar.getByRole("button", { name: /^Shaan’s Mac mini/ }).click();
  await expect.element(screen.getByText("paperclip")).not.toBeInTheDocument();

  await toolbar.getByRole("button", { name: /^Camron’s MacBook Pro/ }).click();
  await expect.element(screen.getByText("Not reachable right now.")).toBeVisible();
});
