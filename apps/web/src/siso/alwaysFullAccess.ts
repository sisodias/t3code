// SISO: every thread runs full-access; the server enforces it (apps/server/src/siso/alwaysFullAccess.ts). The composer,
// its compact menu and Settings hide the runtime-mode pickers behind this flag rather than deleting upstream's code.
export const SISO_ALWAYS_FULL_ACCESS = true;
