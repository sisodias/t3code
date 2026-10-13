import type { ModelSelection } from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";

/** SISO: a thread's own auto-compact point, kept in its model options as
    `autoCompactWindow` (tokens) by the composer's context meter. The Claude SDK
    takes it as the `autoCompactWindow` setting; it beats the instance's
    "Auto-compact after" and, being in the selection, reopens the query on the
    next turn. Same range as the instance setting: 100,000 to 1,000,000. */
export const SISO_AUTO_COMPACT_OPTION = "autoCompactWindow";

export function sisoAutoCompactWindow(selection: ModelSelection): number | undefined {
  const raw = getModelSelectionStringOptionValue(selection, SISO_AUTO_COMPACT_OPTION);
  if (raw === undefined || !/^(?:[1-9]\d{5}|1000000)$/.test(raw)) return undefined;
  return Number(raw);
}

/** The SDK settings entry for {@link sisoAutoCompactWindow}, empty when unset. */
export function sisoAutoCompactSetting(selection: ModelSelection): { autoCompactWindow?: number } {
  const window = sisoAutoCompactWindow(selection);
  return window === undefined ? {} : { autoCompactWindow: window };
}
