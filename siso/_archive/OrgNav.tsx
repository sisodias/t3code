// SISO: Agent Base's org tree (Agent Zero, the folders, the owners with their faces) above T3's own threads. Agent Base
// draws it (its `?embed=nav` page), so the tree is the very one in Agent Base; opening an agent posts here and this opens
// that agent's project: its newest thread, or a new one, adding the project the first time. Shaan, 13 Oct: "how can I
// keep the org tree kind of thing that I have and make that work in here".
import { useEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { CommandId } from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { newProjectId } from "../lib/utils";
import { readProjects, readThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";

const AGENT_BASE = "http://127.0.0.1:5401";
type OpenAgent = { name: string; cwd?: string; project?: string | null };

const trim = (p: string) => p.replace(/\/+$/, "");
const OPEN_KEY = "siso:org-nav-open";

export function SisoOrgNav() {
  const environmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const busy = useRef(false);
  // Folded it shows Agent Zero alone; open, the whole tree (Shaan, 13 Oct: "it just shows agent zero and you click the
  // drop down and it shows the whole tree").
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
  const toggle = () => {
    localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    setOpen(!open);
  };

  useEffect(() => {
    const open = async (agent: OpenAgent) => {
      const root = agent.cwd ? trim(agent.cwd) : "";
      if (!environmentId || !root || busy.current) return;
      busy.current = true;
      try {
        let projectId = readProjects().find(
          (p) => p.environmentId === environmentId && trim(p.workspaceRoot) === root,
        )?.id;
        if (!projectId) {
          const id = newProjectId();
          const result = await createProject({
            environmentId,
            input: {
              projectId: id,
              commandId: CommandId.make(`siso:project:create:${id}`),
              title: agent.name,
              workspaceRoot: root,
              createWorkspaceRootIfMissing: false,
              defaultModelSelection: null,
            },
          });
          if (result._tag !== "Success") return;
          projectId = id;
        }
        const newest = readThreadShells()
          .filter(
            (t) => t.environmentId === environmentId && t.projectId === projectId && !t.archivedAt,
          )
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (newest) {
          await router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(environmentId, newest.id)),
          });
        } else {
          await handleNewThread(scopeProjectRef(environmentId, projectId));
        }
      } finally {
        busy.current = false;
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== AGENT_BASE || event.data?.type !== "siso:open-agent") return;
      void open(event.data.agent as OpenAgent);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [environmentId, createProject, handleNewThread, router]);

  return (
    <div className="siso-org-nav" data-testid="siso-org-nav" data-open={open ? "" : undefined}>
      <iframe src={`${AGENT_BASE}/?embed=nav`} title="SISO org" />
      <button
        type="button"
        className="siso-org-nav__toggle"
        aria-expanded={open}
        aria-label={open ? "Fold the org tree" : "Open the org tree"}
        title={open ? "Fold the org tree" : "Open the org tree"}
        onClick={toggle}
      >
        <ChevronDownIcon size={15} />
      </button>
    </div>
  );
}
