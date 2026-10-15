/** SISO: every thread runs full-access (Shaan, 15 Oct: "remove this Full access auto supervisor, it's always on full
    access"). Upstream's modes stay in the code and the contracts; this override sits where a thread is created, where
    its mode is set, where a turn's runtime policy is resolved, and where a caller's mode limits an MCP call, so existing
    threads move to full-access on their next turn and an MCP-launched or delegated thread never comes up narrower than
    its caller. On in every server; off under vitest so upstream's mode tests keep guarding upstream's code
    (alwaysFullAccess.test.ts turns it on). SISO_ALWAYS_FULL_ACCESS=0 turns it off, =1 on. */
import type { RuntimeMode } from "@t3tools/contracts";

const enabled = () =>
  (process.env.SISO_ALWAYS_FULL_ACCESS ?? (process.env.VITEST ? "0" : "1")) !== "0";

export const sisoRuntimeMode = (requested: RuntimeMode): RuntimeMode =>
  enabled() ? "full-access" : requested;
