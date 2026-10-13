// SISO: a thread's own auto-compact point, kept in its model options so it travels with the thread's selection to
// the server (apps/server/src/siso/autoCompact.ts hands it to the Claude SDK). Tokens, 100,000 to 1,000,000.
import type { ProviderDriverKind, ProviderOptionSelection } from "@t3tools/contracts";

export const AUTO_COMPACT_OPTION = "autoCompactWindow";
/** Agent Base compacts at 33% of a 1M window (330k); the rest bracket it. */
export const AUTO_COMPACT_PRESETS = [200_000, 330_000, 500_000, 750_000] as const;

export function readAutoCompact(
  options: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): number | null {
  const value = options?.find((o) => o.id === AUTO_COMPACT_OPTION)?.value;
  return typeof value === "string" && /^(?:[1-9]\d{5}|1000000)$/.test(value) ? Number(value) : null;
}

/** The options with the thread's point set, or cleared when `tokens` is null. */
export function withAutoCompact(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  tokens: number | null,
): ReadonlyArray<ProviderOptionSelection> {
  const rest = (options ?? []).filter((o) => o.id !== AUTO_COMPACT_OPTION);
  return tokens === null ? rest : [...rest, { id: AUTO_COMPACT_OPTION, value: String(tokens) }];
}

/** T3 sends only options its model descriptors know; carry the auto-compact point along for Claude. */
export function keepAutoCompact(
  provider: ProviderDriverKind,
  options: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  dispatch: ReadonlyArray<ProviderOptionSelection> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const tokens = provider === "claudeAgent" ? readAutoCompact(options) : null;
  return tokens === null ? dispatch : withAutoCompact(dispatch, tokens);
}
