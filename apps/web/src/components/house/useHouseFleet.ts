import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { projectEnvironment } from "../../state/projects";
import { FLEET_FILE_PATH, parseHouseFleet } from "./houseBoard.logic";

const noRead = Atom.make(null).pipe(Atom.withLabel("house-board:no-read"));

/** A file on the server's machine; `~/` paths resolve there, so any project folder serves as cwd. */
export function useHostFile(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  path: string | null,
) {
  const result = useAtomValue(
    environmentId === null || cwd === null || path === null
      ? noRead
      : projectEnvironment.readFile({
          environmentId,
          input: { cwd, relativePath: path, allowMissing: true },
        }),
  );
  if (result === null) return { loading: false, contents: null };
  if (!AsyncResult.isSuccess(result)) return { loading: result.waiting, contents: null };
  return {
    loading: false,
    contents: result.value.exists === false ? null : result.value.contents,
  };
}

export function useHouseFleet(environmentId: EnvironmentId | null, cwd: string | null) {
  const file = useHostFile(environmentId, cwd, FLEET_FILE_PATH);
  return { loading: file.loading, fleet: parseHouseFleet(file.contents) };
}
