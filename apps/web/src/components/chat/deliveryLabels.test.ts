import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { steerMarkerLabel, waitingMessageStatus } from "./deliveryLabels";

// No I18nProvider is mounted, so the default resolver returns the English source.
describe("delivery labels", () => {
  it("calls a message held for a starting turn sent, not queued", () => {
    const status = waitingMessageStatus({ steerWhenReadyRunId: RunId.make("run:starting") });
    expect(status.queued).toBe(false);
    expect(status.label).not.toMatch(/queued/i);
    expect(status.label).toBe("Sent · lands when the turn starts");
  });

  it("says queued, with the reason, only for a message kept as a new turn", () => {
    expect(waitingMessageStatus({ freshContext: true })).toMatchObject({
      queued: true,
      label: "Queued · fresh session",
    });
    expect(
      waitingMessageStatus({ queueReason: "this provider cannot take a message during a turn." }),
    ).toMatchObject({
      queued: true,
      label: "Queued",
      detail: "Not sent: this provider cannot take a message during a turn.",
    });
    expect(waitingMessageStatus(undefined).queued).toBe(true);
  });

  it("says an unread steer is sent and lands after the current step", () => {
    const marker = steerMarkerLabel({ intent: "steer", unread: true });
    expect(marker.label).toBe("Sent · lands after the current step");
    expect(marker.label).not.toMatch(/waiting/i);
    expect(steerMarkerLabel({ intent: "steer", unread: false }).label).toBe("Steer");
  });
});
