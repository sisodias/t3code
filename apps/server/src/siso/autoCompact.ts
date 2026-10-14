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
  if (raw === undefined || !/^(?:[1-9]\d{5}|1000000)$/.test(raw)) {
    return /haiku/i.test(selection.model) ? SISO_HAIKU_AUTO_COMPACT : undefined;
  }
  return Number(raw);
}

/** Shaan: every Haiku thread compacts at 100k unless the thread sets its own point. */
export const SISO_HAIKU_AUTO_COMPACT = 100_000;

/** The SDK settings entry for {@link sisoAutoCompactWindow}, empty when unset. */
export function sisoAutoCompactSetting(selection: ModelSelection): { autoCompactWindow?: number } {
  const window = sisoAutoCompactWindow(selection);
  return window === undefined ? {} : { autoCompactWindow: window };
}

/** SISO: whether Claude compacts on its own. Off unless the instance's "Auto-compact" is on or the thread set its
    own point (both are points Shaan chose); when off, only the Compact button compacts. The instance's
    "Auto-compact after" is the point when on, else Claude's default. Settings that are a file path pass through. */
export function sisoAutoCompactQuerySettings<S extends object>(
  querySettings: string | S | undefined,
  instance: { readonly autoCompact: boolean; readonly autoCompactWindow: string } | undefined,
  threadWindow: number | undefined,
): string | S | undefined {
  if (instance === undefined || typeof querySettings === "string") return querySettings;
  const instanceWindow =
    instance.autoCompactWindow.length > 0 && threadWindow === undefined
      ? { autoCompactWindow: Number(instance.autoCompactWindow) }
      : {};
  return {
    ...querySettings,
    ...instanceWindow,
    autoCompactEnabled: instance.autoCompact || threadWindow !== undefined,
  } as S;
}
