import "~/index.css";

import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadAgentInfoContent } from "./ThreadAgentInfo";

const at = DateTime.makeUnsafe("2026-12-05T10:00:00Z");
const thread = {
  title: "Fix the sidebar",
  branch: "siso/sidebar",
  createdAt: at,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread:info"),
  },
  pullRequests: [],
};

it("shows what the agent wrote about itself and the branch it pushed", async () => {
  await using _screen = await render(
    <ThreadAgentInfoContent
      taskList={null}
      thread={{
        ...thread,
        agentCard: {
          role: "SISO lead",
          lifespan: "standing",
          about: "Runs SISO's house.",
          now: "Reviewing the fleet page",
          done: ["Shipped the Info button"],
          next: ["Wire the sidebar"],
          updatedAt: at,
        },
      }}
    />,
  );
  await expect.element(page.getByText("SISO lead")).toBeVisible();
  await expect.element(page.getByText("Long-term agent")).toBeVisible();
  await expect.element(page.getByText("Reviewing the fleet page")).toBeVisible();
  await expect.element(page.getByText("Shipped the Info button")).toBeVisible();
  await expect.element(page.getByText("Wire the sidebar")).toBeVisible();
  await expect.element(page.getByText("siso/sidebar")).toBeVisible();
});

it("tells the user how an agent fills in a missing card", async () => {
  await using _screen = await render(
    <ThreadAgentInfoContent taskList={null} thread={{ ...thread, agentCard: null }} />,
  );
  await expect.element(page.getByText("Fix the sidebar")).toBeVisible();
  await expect.element(page.getByText(/has not written its card yet/)).toBeVisible();
});
