// SISO: Agent Base's org tree, drawn natively in T3's sidebar (it was an iframe of Agent Base's ?embed=nav page, which
// boxed it at a fixed height, cut its hover cards and left it narrower than T3's rows). Agent Zero on top, then each nav
// workspace with its sub-projects and live owners, joined by the coloured lines; T3's threads follow in the same scroll.
// Shaan, 14 Oct: "I want it to be agent 0 at the top. Like literally this one is what I want. We'll just keep threads
// separately below that ... it needs to be clean so the full width still used ... T3 code they have better UI principles
// but I like how all of our agents connect up". Ported from Agent Base's Sidebar.tsx (WorkspaceNav, TreeLines).
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  BoxIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  LaptopIcon,
  PaletteIcon,
} from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { CommandId } from "@t3tools/contracts";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";

import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { newProjectId } from "../lib/utils";
import {
  readProjects,
  readThreadShells,
  useThreadShells,
  waitForThreadShell,
} from "../state/entities";
import { agentSessionImport } from "../state/agentSessions";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { toastManager } from "../components/ui/toast";
import { hasUnseenCompletion, resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { useUiStateStore } from "../uiStateStore";
import { AgentFace, LivingIcon, WorkspaceMark } from "./halo-face/living-assets";
import {
  faceFor,
  useAgentBase,
  type SisoAgent,
  type SisoStatus,
  type SisoWorkspace,
} from "./agentBase";
import { GroupPageLink } from "./GroupPage";
import { SeatPageLink } from "./SeatPage";

const ZERO_LINE = "rgba(34, 211, 238, 0.5)";
const FOLDER_ICON: Record<string, "rolodex" | "web" | "estate" | "library"> = {
  clients: "rolodex",
  research: "web",
  playground: "estate",
  library: "library",
};
const BRANDS = new Set(["agent-base", "siso-agency", "halo"]);
// Shaan works almost only in HALO and SISO Agency; the Library (Research, Playground, PEOPLE-GRAPH, AGENTS-HUB) starts shut.
const CLOSED_BY_DEFAULT = new Set(["library", "playground"]);
// ESTATE is a seat again, in the Agent Infrastructure folder with CAMS-LAPTOP and TOKENS (Shaan, 14 Oct ~20:10).
const INFRA = new Set(["HEALTH", "EFFICIENCY"]);
const OPEN_KEY = "siso:org-open";
const THREADS_KEY = "siso:threads-open";
const ORG_KEY = "siso:org-chart-open";
type RunShell = {
  latestRun?: { status?: string } | null;
  hasPendingApprovals?: boolean;
  hasPendingUserInput?: boolean;
};
/** A sub-agent's thread belongs to the thread that spawned it, not to a seat's folder. */
const isChild = (t: { lineage?: { relationshipToParent?: string | null } | null }) =>
  t.lineage?.relationshipToParent === "subagent";
/** What a SISO Code thread is doing right now, in the tree's words: working, needs you, failed or idle. */
const runStatus = (t: RunShell): SisoStatus => {
  if (t.hasPendingApprovals || t.hasPendingUserInput) return "needs";
  const run = t.latestRun?.status;
  if (run === "running" || run === "starting" || run === "queued") return "working";
  if (run === "failed") return "failed";
  return "idle";
};
const ZERO_NAME = "Agent Zero";
const soft = (hex: string, alpha = 0.55) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return ZERO_LINE;
  const n = parseInt(m[1]!, 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};
const trim = (p: string) => p.replace(/\/+$/, "");

/** The nav home of a workspace id: itself if it is in the nav, else its nearest nav ancestor (Agent Base's navHome). */
function navHome(id: string | null | undefined, all: SisoWorkspace[]): string | null {
  let w = all.find((x) => x.id === id);
  for (let i = 0; w && i < 8; i++) {
    if (w.nav) return w.id;
    w = all.find((x) => x.id === w!.parent);
  }
  return null;
}
const unplaced = (a: SisoAgent, all: SisoWorkspace[]) =>
  !a.workspace || a.workspace === "unassigned" || !all.some((w) => w.id === a.workspace);
const markOf = (a: SisoAgent) => (a.navOffline ? "offline" : a.status);

/** A seat whose siso-host still runs it: SISO Code must not resume the same Claude session beside it (two writers). */
const hostLive = (a: SisoAgent) => a.row === "live" && a.host?.state === "live";
/** The thread pinned as the seat (Agent Base's t3-seats.json `thread`, Shaan's pick), when it still exists. */
const pinnedThreadId = (
  a: SisoAgent,
  shells: ReadonlyArray<{ id: string; archivedAt?: unknown }>,
) => (a.thread ? shells.find((t) => !t.archivedAt && t.id === a.thread)?.id : undefined);
/** The T3 thread that is a seat: its pinned thread, else the one carrying its Claude session (T3's importer names it
 * import:<instance>:<session>). */
const seatThreadId = (a: SisoAgent, shells: ReadonlyArray<{ id: string; archivedAt?: unknown }>) =>
  a.thread
    ? pinnedThreadId(a, shells)
    : a.session
      ? shells.find((t) => !t.archivedAt && t.id.endsWith(`:${a.session}`))?.id
      : undefined;

/** Seats that run off the laptop: `runsOn` in t3-seats.json (apps/server/src/siso/seatRoute.ts), e.g. "mini" for a seat on
 * the Mac mini's own SISO Code server (.agents/adr/0001-seats-on-the-mini.md). */
export function useSeatHosts() {
  const [hosts, setHosts] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    const pull = () =>
      fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/seat-hosts"), {
        credentials: "include",
        cache: "no-store",
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ hosts?: Record<string, string> }>) : null))
        .then((body) => live && body && setHosts(body.hosts ?? {}))
        .catch(() => {});
    void pull();
    const timer = window.setInterval(pull, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  return hosts;
}

/** Opening a seat opens its own conversation here. A pinned thread opens straight away (no import, no new thread). A seat already handed to SISO Code opens its thread; a seat whose host
 * has stopped is adopted first (T3 imports its Claude session, the thread is named and pinned as the seat); a seat still
 * running under siso-host opens its project, as before, until it is handed over (siso-agent-zero bin/seat-to-t3). */
export function useOpenAgent(hosts: Readonly<Record<string, string>>) {
  const environmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });
  const updateMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const busy = useRef(false);
  return useCallback(
    async (agent: SisoAgent) => {
      if (!environmentId) return;
      // The pinned thread may live on another connected server (a seat on the Mac mini); open it there.
      const pinned = agent.thread
        ? readThreadShells().find((t) => !t.archivedAt && t.id === agent.thread)
        : undefined;
      if (pinned) {
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(pinned.environmentId, pinned.id)),
        });
        return;
      }
      // A seat that runs elsewhere is never adopted or started on the laptop; its server just is not paired here yet.
      const runsOn = hosts[agent.name];
      if (runsOn) {
        toastManager.add({
          type: "info",
          title: `${agent.name} runs on the ${runsOn === "mini" ? "Mac mini" : runsOn}`,
          description:
            "Pair that server once in Settings > Connections > Add environment to open it here.",
        });
        await router.navigate({ to: "/settings/connections" });
        return;
      }
      // A pinned seat opens its pinned thread even before the thread list has loaded, never the older thread carrying
      // its Claude session (15 Oct: Agent Zero opened, and renamed, its parked import thread).
      if (agent.thread) {
        const ref = scopeThreadRef(environmentId, agent.thread as never);
        await waitForThreadShell(ref, 5000);
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
        return;
      }
      const root = agent.cwd ? trim(agent.cwd) : "";
      if (!root || busy.current) return;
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
        const shells = () => readThreadShells().filter((t) => t.environmentId === environmentId);
        let seatThread = seatThreadId(agent, shells());
        if (!seatThread && agent.session && !hostLive(agent)) {
          await importThreads({ environmentId, input: { projectId, expectedWorkspaceRoot: root } });
          for (let i = 0; i < 20 && !seatThread; i++) {
            await new Promise((r) => setTimeout(r, 150));
            seatThread = seatThreadId(agent, shells());
          }
        }
        if (seatThread) {
          const ref = scopeThreadRef(environmentId, seatThread as never);
          await waitForThreadShell(ref, 3000);
          const shell = shells().find((t) => t.id === seatThread);
          if (shell && shell.title !== agent.name) {
            await updateMetadata({
              environmentId,
              input: { threadId: shell.id, title: agent.name },
            });
          }
          await router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(ref),
          });
          return;
        }
        const newest = shells()
          .filter((t) => t.projectId === projectId && !t.archivedAt)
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
    },
    [environmentId, hosts, createProject, importThreads, updateMetadata, handleNewThread, router],
  );
}

const Machine = ({ a, runsOn }: { a: SisoAgent; runsOn: string | undefined }) => {
  const away =
    !!runsOn || (!!a.machine && !/laptop|macbook/i.test(`${a.machineKey ?? ""} ${a.machine}`));
  const Icon = away ? BoxIcon : LaptopIcon;
  return (
    <span
      className="siso-org__machine"
      title={runsOn === "mini" ? "Runs on the Mac mini" : (runsOn ?? a.machine ?? "Laptop")}
    >
      <Icon size={11} />
    </span>
  );
};

function Logo({
  w,
  tree,
  parent,
  color,
}: {
  w: SisoWorkspace;
  tree: string;
  parent: string;
  color: string;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <span
      className="siso-org__logo"
      aria-hidden
      data-tree-id={tree}
      data-tree-parent={parent}
      data-tree-color={color}
    >
      {w.id in FOLDER_ICON ? (
        <LivingIcon name={FOLDER_ICON[w.id]!} size={22} variant="glyph" />
      ) : w.id === "ui-hub" ? (
        <PaletteIcon size={18} />
      ) : BRANDS.has(w.id) ? (
        <WorkspaceMark brand={w.id as "halo"} size={22} />
      ) : w.logo && !missing ? (
        <img
          src={resolvePrimaryEnvironmentHttpUrl("/api/siso/workspace-logo", { id: w.id })}
          alt=""
          onError={() => setMissing(true)}
        />
      ) : (
        <FolderIcon size={20} />
      )}
    </span>
  );
}

/** One SVG layer drawn from where the faces and icons are (Agent Base's TreeLines): each child gets an elbow from the
 * bottom of its parent's icon to the left edge of its own. */
function TreeLines({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement | null>(null);
  const svg = useRef<SVGSVGElement | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const layer = svg.current;
    if (!el || !layer) return;
    let frame = 0;
    let drawn = "";
    const draw = () => {
      frame = 0;
      const R = el.getBoundingClientRect();
      const ids = new Map<string, DOMRect>();
      el.querySelectorAll<HTMLElement>("[data-tree-id]").forEach((n) =>
        ids.set(n.dataset.treeId!, n.getBoundingClientRect()),
      );
      const paths: string[] = [];
      el.querySelectorAll<HTMLElement>("[data-tree-parent]").forEach((c) => {
        const P = ids.get(c.dataset.treeParent!);
        const C = c.getBoundingClientRect();
        if (!P || !P.width || !C.width) return;
        const x = (P.left + P.right) / 2 - R.left;
        const y0 = P.bottom - R.top;
        const cy = (C.top + C.bottom) / 2 - R.top;
        const x1 = C.left - R.left;
        const k = Math.min(9, (cy - y0) / 2, (x1 - x) / 2);
        if (k <= 0) return;
        paths.push(
          `<path d="M${x.toFixed(1)} ${y0.toFixed(1)}V${(cy - k).toFixed(1)}Q${x.toFixed(1)} ${cy.toFixed(1)} ${(x + k).toFixed(1)} ${cy.toFixed(1)}H${x1.toFixed(1)}" stroke="${c.dataset.treeColor ?? ZERO_LINE}"/>`,
        );
      });
      const html = paths.join("");
      if (html === drawn) return;
      drawn = html;
      layer.innerHTML = html;
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    const resize = new ResizeObserver(later);
    resize.observe(el);
    const mutate = new MutationObserver((records) => {
      if (records.some((r) => !layer.contains(r.target))) later();
    });
    mutate.observe(el, { childList: true, subtree: true });
    void document.fonts?.ready.then(later);
    return () => {
      resize.disconnect();
      mutate.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="siso-org__tree" ref={root}>
      <svg
        ref={svg}
        className="siso-org__lines"
        aria-hidden
        fill="none"
        strokeWidth={1.3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {children}
    </div>
  );
}

export function SisoOrgTree() {
  const snap = useAgentBase();
  const hosts = useSeatHosts();
  const openAgent = useOpenAgent(hosts);
  const [opened, setOpened] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}");
    } catch {
      return {};
    }
  });
  const [active, setActive] = useState<string | null>(null);
  // T3's threads fold under one "Threads" header like its Settled shelf; the agents live in the tree above (Shaan, 14 Oct:
  // "why isn't the threads in a drop down like settled ... I've already got the agents connected up in my agent zero side nav").
  const [threadsOpen, setThreadsOpen] = useState(() => localStorage.getItem(THREADS_KEY) !== "0");
  const toggleThreads = () => {
    localStorage.setItem(THREADS_KEY, threadsOpen ? "0" : "1");
    setThreadsOpen(!threadsOpen);
  };
  const shells = useThreadShells();
  // Each seat's thread, looked up once per shell change: a scan per seat inside a scan per shell was O(seats x shells²)
  // on every render and kept the page at ~100% CPU while seats streamed (Agent Zero, 16 Oct 15:42).
  const seatShells = useMemo(() => {
    const byId = new Map<string, (typeof shells)[number]>();
    const bySession = new Map<string, (typeof shells)[number]>();
    const byProject = new Map<string, Array<(typeof shells)[number]>>();
    for (const t of shells) {
      if (t.archivedAt) continue;
      byId.set(t.id, t);
      const session = t.id.slice(t.id.lastIndexOf(":") + 1);
      if (session !== t.id && !bySession.has(session)) bySession.set(session, t);
      if (isChild(t)) continue;
      const list = byProject.get(t.projectId);
      if (list) list.push(t);
      else byProject.set(t.projectId, [t]);
    }
    return { byId, bySession, byProject };
  }, [shells]);
  const seatThread = (a: SisoAgent) =>
    a.thread
      ? seatShells.byId.get(a.thread)
      : a.session
        ? seatShells.bySession.get(a.session)
        : undefined;
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const router = useRouter();
  // The org chart folds under its own header like Threads and Settled (Shaan, 14 Oct: "it should have its own drop-down
  // called org chart").
  const [orgOpen, setOrgOpen] = useState(() => localStorage.getItem(ORG_KEY) !== "0");
  const toggleOrg = () => {
    localStorage.setItem(ORG_KEY, orgOpen ? "0" : "1");
    setOrgOpen(!orgOpen);
  };
  if (!snap) return null;
  const { workspaces } = snap;
  // A seat handed to SISO Code has no siso-host any more: it stays in the tree from its thread here, with T3's run state.
  // Handed over (bin/seat-to-t3): Agent Base lists it as row "t3"; it stays in the tree with T3's run state.
  const inT3 = (a: SisoAgent) => a.row === "t3" || (!hostLive(a) && !!seatThread(a));
  // A finished reply Shaan has not opened yet (Shaan, 15 Oct: "when the agents output something to me and I haven't
  // clicked on it ... they should go a certain color"). T3's own seen-watermark, so opening the thread clears it.
  const unread = (t: (typeof shells)[number] | undefined) =>
    !!t &&
    runStatus(t) === "idle" &&
    hasUnseenCompletion({
      ...t,
      lastVisitedAt: resolveThreadLastVisitedAt(
        t.lastVisitedAt,
        localVisits[scopedThreadKey(scopeThreadRef(t.environmentId, t.id))],
      ),
    });
  const seatUnread = (a: SisoAgent) => unread(seatThread(a));
  const t3Status = (a: SisoAgent): SisoStatus => {
    const t = seatThread(a);
    return t ? runStatus(t) : a.status;
  };
  // A seat is a folder of its project's other threads (Shaan, 14 Oct: "inside Halo any threads and stuff that shows up
  // will show up there"). Sub-agent threads stay with their parent, not here.
  const projects = readProjects();
  const threadsOf = (a: SisoAgent) => {
    const root = a.cwd ? trim(a.cwd) : "";
    if (!root) return [];
    const ids = new Set(projects.filter((p) => trim(p.workspaceRoot) === root).map((p) => p.id));
    const own = seatThread(a)?.id;
    return [...ids]
      .flatMap((id) => seatShells.byProject.get(id) ?? [])
      .filter((t) => t.id !== own)
      .toSorted((x, y) => y.updatedAt.localeCompare(x.updatedAt))
      .slice(0, 8);
  };
  const goThread = (t: (typeof shells)[number]) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(t.environmentId, t.id)),
    });
  const agents = snap.agents.map((a) =>
    inT3(a) ? { ...a, row: "live", navOwner: true, navOffline: false, status: t3Status(a) } : a,
  );
  // Agent Zero handed to SISO Code comes back as a plain "t3" row; it still heads the tree.
  const zero = agents.find((a) => a.zero) ?? agents.find((a) => a.name === ZERO_NAME);
  const nav = workspaces.filter((w) => w.nav).toSorted((a, b) => a.order - b.order);
  const isNested = (w: SisoWorkspace) => !!w.parent && nav.some((p) => p.id === w.parent);
  // A seat's own thread shows as the seat in the tree and in T3's thread list too (Shaan, 14 Oct).
  const looseThreads = shells.filter((t) => !t.archivedAt).length;
  const live = agents.filter(
    (a) =>
      a.navOwner &&
      a.row === "live" &&
      !a.zero &&
      a.name !== ZERO_NAME &&
      !INFRA.has(a.name.toUpperCase()),
  );
  const zeroSeats = agents.filter(
    (a) => a !== zero && a.workspace === "zero" && a.row === "live" && a.navOwner,
  );
  const needs = agents.filter((a) => !a.zero && a.row === "live" && a.status === "needs").length;
  const ownersOf = (id: string) => {
    const own = live.filter((a) =>
      id === "playground"
        ? unplaced(a, workspaces) || navHome(a.workspace, workspaces) === id
        : navHome(a.workspace, workspaces) === id,
    );
    // The group's head (its workspace owner) leads; the rest keep the seat file's order (t3-seats.json).
    const head = workspaces.find((w) => w.id === id)?.owner?.toUpperCase();
    const roots = own
      .filter((a) => !own.some((p) => p.id === a.navParentId))
      .toSorted(
        (a, b) => Number(b.name.toUpperCase() === head) - Number(a.name.toUpperCase() === head),
      );
    return roots.flatMap((a) => [a, ...own.filter((c) => c.navParentId === a.id)]);
  };
  const workingIn = (id: string): number =>
    ownersOf(id).filter((a) => a.status === "working").length +
    nav.filter((k) => k.parent === id).reduce((n, k) => n + workingIn(k.id), 0);
  const open = (a: SisoAgent) => {
    setActive(a.id);
    void openAgent(a);
  };
  const toggle = (id: string, now: boolean) =>
    setOpened((s) => {
      const next = { ...s, [id]: !now };
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      return next;
    });

  /** A seat's threads, folded under it: each with its own live state. */
  const seatThreads = (a: SisoAgent, tree: string, line: string): ReactNode => {
    const ts = threadsOf(a);
    if (!ts.length) return null;
    return (
      <div className="siso-org__kids siso-org__seat-threads">
        {ts.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`siso-org__thread${unread(t) ? " is-unread" : ""}`}
            title={t.title}
            onClick={() => goThread(t)}
          >
            <span
              className={`siso-org__dot is-${unread(t) ? "unread" : runStatus(t)}`}
              data-tree-parent={tree}
              data-tree-color={line}
            />
            <span className="siso-org__thread-title">{t.title}</span>
          </button>
        ))}
      </div>
    );
  };
  const seatKey = (a: SisoAgent) => `seat:${a.name}`;
  const Fold = ({ a }: { a: SisoAgent }) => {
    if (!threadsOf(a).length) return null;
    const isOpen = !!opened[seatKey(a)];
    return (
      <span
        role="button"
        tabIndex={0}
        className="siso-org__fold"
        aria-expanded={isOpen}
        title={isOpen ? "Hide its threads" : `${threadsOf(a).length} threads`}
        onClick={(e) => {
          e.stopPropagation();
          toggle(seatKey(a), isOpen);
        }}
      >
        {isOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
      </span>
    );
  };
  /** One seat: its face with a live ring, its name, and (opened) its threads. */
  const seat = (a: SisoAgent, tree: string, line: string): ReactNode => {
    const st = `a:${a.id}`;
    return (
      <Fragment key={a.id}>
        <button
          type="button"
          className={`siso-org__owner${active === a.id ? " is-active" : ""}${a.navOffline ? " is-offline" : ""}${seatUnread(a) ? " is-unread" : ""}`}
          title={a.cwd ?? a.name}
          onClick={() => open(a)}
        >
          <span
            className={`siso-org__ring is-${markOf(a)}`}
            data-tree-id={st}
            data-tree-parent={tree}
            data-tree-color={line}
          >
            <AgentFace {...faceFor(a)} size={20} />
          </span>
          <b>{a.name}</b>
          {a.serviceHost?.park?.status === "waiting" && (
            <span
              aria-label="Waiting for usage reset"
              title={
                a.serviceHost.park.resetAt
                  ? `Resumes after ${new Date(a.serviceHost.park.resetAt).toLocaleString()}`
                  : "Reset time unavailable; resume manually"
              }
            >
              ⌛
            </span>
          )}
          {seatUnread(a) && <span className="siso-org__unread" aria-label="New reply" />}
          <Machine a={a} runsOn={hosts[a.name]} />
          <SeatPageLink name={a.name} />
          <Fold a={a} />
        </button>
        {opened[seatKey(a)] && seatThreads(a, st, line)}
      </Fragment>
    );
  };

  const node = (w: SisoWorkspace, parentTree: string, parentColor: string): ReactNode => {
    const kids = nav.filter((k) => k.parent === w.id);
    const owners = ownersOf(w.id);
    const tree = `w:${w.id}`;
    const line = soft(w.color);
    // A group with one seat is the seat: HALO is the HALO agent, not "HALO > HALO" (Agent Zero's org design, 14 Oct).
    if (kids.length === 0 && owners.length === 1) {
      const a = owners[0]!;
      return (
        <div className="siso-org__ws" key={w.id} style={{ "--ws-color": w.color } as CSSProperties}>
          <button
            type="button"
            className={`siso-org__ws-row${active === a.id ? " is-active" : ""}`}
            title={a.cwd ?? a.name}
            onClick={() => open(a)}
          >
            <span className={`siso-org__ring is-${markOf(a)}`}>
              <Logo w={w} tree={tree} parent={parentTree} color={parentColor} />
            </span>
            <span className="siso-org__ws-name">{w.name}</span>
            <SeatPageLink name={a.name} />
            <Fold a={a} />
          </button>
          {opened[seatKey(a)] && seatThreads(a, tree, line)}
        </div>
      );
    }
    const isOpen = opened[w.id] ?? !CLOSED_BY_DEFAULT.has(w.id);
    const has = kids.length > 0 || owners.length > 0;
    const working = workingIn(w.id);
    // The head leads; then busy seats, so what is moving is at the top of its group.
    const head = w.owner?.toUpperCase();
    const rank = (a: SisoAgent) =>
      a.name.toUpperCase() === head
        ? -1
        : a.navOffline
          ? 3
          : (({ needs: 0, working: 1, failed: 1 } as Record<string, number>)[markOf(a)] ?? 2);
    const seats = owners.toSorted((x, y) => rank(x) - rank(y));
    return (
      <div className="siso-org__ws" key={w.id} style={{ "--ws-color": w.color } as CSSProperties}>
        <button
          type="button"
          className="siso-org__ws-row"
          aria-expanded={has ? isOpen : undefined}
          onClick={() => has && toggle(w.id, isOpen)}
        >
          <Logo w={w} tree={tree} parent={parentTree} color={parentColor} />
          <span className="siso-org__ws-name">{w.name}</span>
          {owners.length > 1 && <GroupPageLink id={w.id} name={w.name} />}
          {working > 0 && (
            <span className="siso-org__working" title={`${working} working`}>
              {working}
            </span>
          )}
          {has && (isOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />)}
        </button>
        {isOpen && has && (
          <div className="siso-org__kids">
            {seats.map((a) => seat(a, tree, line))}
            {kids.map((k) => node(k, tree, line))}
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      className="siso-org"
      data-testid="siso-org-tree"
      aria-label="SISO agents"
      data-threads-closed={threadsOpen ? undefined : ""}
    >
      <div className="siso-org__section">
        <CollapsibleSectionHeader
          expanded={orgOpen}
          onClick={toggleOrg}
          tone="muted"
          data-testid="siso-org-toggle"
        >
          {orgOpen || needs === 0 ? "Org chart" : `Org chart (${needs} need you)`}
        </CollapsibleSectionHeader>
      </div>
      {orgOpen && (
        <TreeLines>
          {zero && (
            <button
              type="button"
              className={`siso-org__zero${active === zero.id ? " is-active" : ""}${seatUnread(zero) ? " is-unread" : ""}`}
              onClick={() => open(zero)}
              title={zero.cwd ?? "Agent Zero"}
            >
              <span className={`siso-org__ring is-${markOf(zero)}`} data-tree-id="zero">
                <AgentFace {...faceFor(zero)} size={34} />
              </span>
              <b>Agent Zero</b>
              {seatUnread(zero) && <span className="siso-org__unread" aria-label="New reply" />}
              <SeatPageLink name={zero.name} />
              {needs > 0 && (
                <span className="siso-org__needs" title={`${needs} need you`}>
                  {needs}
                </span>
              )}
            </button>
          )}
          {/* Agent Zero's own owners (the estate) sit directly under it. */}
          {zeroSeats.length > 0 && (
            <div className="siso-org__kids">{zeroSeats.map((a) => seat(a, "zero", ZERO_LINE))}</div>
          )}
          <div className="siso-org__workspaces">
            {nav.filter((w) => !isNested(w)).map((w) => node(w, "zero", ZERO_LINE))}
          </div>
        </TreeLines>
      )}
      <a className="siso-org__zero" href="/siso/work">
        Tasks and Console
      </a>
      <div className="siso-org__threads">
        <CollapsibleSectionHeader
          expanded={threadsOpen}
          onClick={toggleThreads}
          tone="muted"
          data-testid="siso-threads-toggle"
        >
          {threadsOpen ? "Threads" : `Threads (${looseThreads})`}
        </CollapsibleSectionHeader>
      </div>
    </section>
  );
}
