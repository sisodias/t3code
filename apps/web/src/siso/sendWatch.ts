// SISO: a send never goes quiet. Shaan, 14 Oct: "I'm sending you responses and it's not going through". T3's send
// awaits the server's ack with no timeout, and a dropped connection's error is sanitized to nothing, so a message could
// hang or vanish without a word. ChatView.tsx wraps its send in these: a toast while the ack is late, and a plain
// "Message not sent" with Retry (or Copy, when the composer already holds other text) when it fails.
import { toastManager } from "../components/ui/toast";

/** How long a send may wait for the server's ack before the user is told. */
export const SISO_SEND_LATE_MS = 15_000;

/** Resolves as `promise` does; shows "Still sending" while the ack is later than {@link SISO_SEND_LATE_MS}. */
export function sisoWatchSend<T>(promise: Promise<T>): Promise<T> {
  let toastId: ReturnType<typeof toastManager.add> | null = null;
  const timer = window.setTimeout(() => {
    toastId = toastManager.add({
      type: "loading",
      title: "Still sending…",
      description:
        "The server has not confirmed your message after 15 seconds. It stays here until it lands or fails.",
      timeout: 0,
    });
  }, SISO_SEND_LATE_MS);
  return promise.finally(() => {
    window.clearTimeout(timer);
    if (toastId !== null) toastManager.close(toastId);
  });
}

/** Says a send failed, with Retry when the text is back in the composer, else Copy so it is never lost. */
export function sisoSendFailed(input: {
  readonly reason: string;
  readonly text: string;
  readonly retry: (() => void) | null;
}) {
  toastManager.add({
    type: "error",
    title: "Message not sent",
    description: input.reason,
    timeout: 0,
    actionProps: input.retry
      ? { children: "Retry", onClick: input.retry }
      : { children: "Copy message", onClick: () => void navigator.clipboard.writeText(input.text) },
  });
}
