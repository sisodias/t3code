import { createContext } from "react";
// Only the focused pane may consume document shortcuts, paste or window focus.
export const SisoChatInputScope = createContext(true);
