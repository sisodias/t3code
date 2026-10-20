import { useAtomMount } from "@effect/atom-react";

import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";

import { runningThreadKeepAliveAtom } from "../../state/threads";

export function RunningThreadKeepAlive() {
  useAtomMount(runningThreadKeepAliveAtom(useThreadRouteRef()));
  return null;
}
