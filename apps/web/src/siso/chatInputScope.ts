import { createContext, type Dispatch, type SetStateAction } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
// Only the focused pane may consume document shortcuts, paste or window focus.
export const SisoChatInputScope = createContext(true);
export const SisoFocusedThreadScope = createContext<ScopedThreadRef | null>(null);
export const SisoSetFocusedThreadScope = createContext<
  Dispatch<SetStateAction<ScopedThreadRef | null>>
>(() => {});
