import type { OrchestrationV2Run } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

interface WaitingMessageStatus {
  /** True only for a message kept as a new turn: it has not been sent to the agent. */
  readonly queued: boolean;
  readonly label: string;
  readonly detail: string;
}

/**
 * What a message waiting below the timeline says. "Queued" is only for a message kept as a new
 * turn (a fresh session, /compact, a message someone queued on purpose) or one that could not
 * join the turn, with the reason. A message held for a turn that is still starting is sent.
 */
export function waitingMessageStatus(
  run: Pick<OrchestrationV2Run, "steerWhenReadyRunId" | "queueReason" | "freshContext"> | undefined,
  resolve: MessageResolver = m,
): WaitingMessageStatus {
  if (run?.steerWhenReadyRunId !== undefined) {
    return {
      queued: false,
      label: resolve(msg("Sent · lands when the turn starts")),
      detail: resolve(
        msg("Sent. The turn is still starting; this message enters it as soon as it runs."),
      ),
    };
  }
  if (run?.freshContext === true) {
    return {
      queued: true,
      label: resolve(msg("Queued · fresh session")),
      detail: resolve(msg("Starts its own session after the current turn.")),
    };
  }
  const label = resolve(msg({ context: "a message that waits for the next turn" })`Queued`);
  if (run?.queueReason !== undefined) {
    return {
      queued: true,
      label,
      detail: resolve(msg`Not sent: ${{ reason: run.queueReason }}`),
    };
  }
  return { queued: true, label, detail: resolve(msg("Starts after the current turn.")) };
}

/** The marker on a message that steered the running turn. */
export function steerMarkerLabel(
  input: {
    readonly intent: "steer" | "promoted_queued_to_steer";
    readonly unread: boolean;
  },
  resolve: MessageResolver = m,
): { readonly label: string; readonly detail: string } {
  if (input.unread) {
    return {
      label: resolve(msg("Sent · lands after the current step")),
      detail: resolve(
        msg(
          "Sent into the running turn. The agent reads it after its current step; nothing running is cancelled.",
        ),
      ),
    };
  }
  return {
    label: resolve(msg({ context: "noun, a message that steers the running turn" })`Steer`),
    detail:
      input.intent === "promoted_queued_to_steer"
        ? resolve(msg("Originally queued, then promoted to steer the active turn"))
        : resolve(msg("Steered the active turn")),
  };
}
