import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { SendIcon, WorkflowIcon } from "lucide-react";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { type FormEvent, useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { threadEnvironment, threadFamilies } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { StatusChip, ThreadLine, ThreadMeta } from "../fleet/FleetMenu";
import {
  buildFleetView,
  type FleetNode,
  fleetThreadFromShell,
  isFleetShell,
} from "../fleet/fleet.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  FLEET_FILE_PATH,
  HOUSE_RECENT_MS,
  type HouseLead,
  houseLeads,
  houseOfProject,
  openRecordRows,
  parseHouseFleet,
  recentHouseThreads,
  selectHouseThreads,
} from "./houseBoard.logic";

const CONNECTED = { kind: "connected" } as const;
const noRead = Atom.make(null).pipe(Atom.withLabel("house-board:no-read"));
const RUNNING_STATUSES = new Set(["queued", "starting", "running", "waiting"]);

function useHostFile(environmentId: EnvironmentId, cwd: string | null, path: string | null) {
  const result = useAtomValue(
    cwd === null || path === null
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

/** Sends a question into the agent's thread the way its composer would. */
function AskBox({ shell }: { readonly shell: EnvironmentThreadShell }) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const followUpBehavior = usePrimarySettings((settings) => settings.followUpBehavior);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (message === "" || state === "sending") return;
    setState("sending");
    const result = await startTurn({
      environmentId: shell.environmentId,
      input: {
        threadId: shell.id,
        message: { messageId: newMessageId(), role: "user", text: message, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        dispatchMode: resolveComposerDispatchMode({
          running: RUNNING_STATUSES.has(shell.runtime?.status ?? ""),
          alternateModifier: false,
          activeTurnDefault: followUpBehavior,
        }),
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") {
      setState("failed");
      return;
    }
    setText("");
    setState("sent");
  };
  return (
    <form className="flex items-center gap-1.5" onSubmit={submit}>
      <Input
        aria-label={gt`Ask ${{ title: shell.title }} a question`}
        className="min-w-0 flex-1"
        onChange={(event) => {
          setText(event.target.value);
          if (state !== "sending") setState("idle");
        }}
        placeholder={
          state === "sent"
            ? gt`Sent. Ask another question`
            : state === "failed"
              ? gt`Could not send. Try again`
              : gt`Ask this agent a question`
        }
        size="sm"
        value={text}
      />
      <Button
        aria-label={gt`Send`}
        disabled={text.trim() === "" || state === "sending"}
        size="icon-sm"
        type="submit"
        variant="ghost"
      >
        <SendIcon />
      </Button>
    </form>
  );
}

function AgentCard({
  node,
  shellByKey,
  nowMs,
}: {
  readonly node: FleetNode;
  readonly shellByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { thread } = node;
  const shell = shellByKey.get(node.key);
  const openPullRequests = (shell?.pullRequests ?? []).filter(
    (pr) => pr.source !== "stack-dismissed" && pr.snapshot?.state === "open",
  );
  const kind =
    node.kind === "owner"
      ? gt({ context: "the lead agent of a house" })`Lead`
      : node.kind === "helper"
        ? gt({ context: "a sub-agent under an agent chat" })`Helper`
        : gt({ context: "a forked or delegated agent chat" })`Lane`;
  return (
    <li data-house-agent={node.kind}>
      <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/40 p-2.5">
        <button
          className="flex min-w-0 flex-col gap-0.5 rounded-sm text-left outline-hidden hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.threadId)),
            })
          }
          type="button"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 rounded-sm bg-muted px-1 text-3xs font-medium text-muted-foreground uppercase">
              {kind}
            </span>
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {thread.title}
            </span>
            <span className="ml-auto">
              <StatusChip thread={thread} />
            </span>
          </span>
          <ThreadLine nowMs={nowMs} reach={CONNECTED} thread={thread} />
          <span className="flex min-w-0 items-center gap-3">
            <ThreadMeta machineLabel={null} nowMs={nowMs} thread={thread} />
            {thread.backgroundTaskCount > 0 ? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                <WorkflowIcon className="size-3" />
                {gt`${{ count: thread.backgroundTaskCount }} running`}
              </span>
            ) : null}
            {openPullRequests.length > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                <PullRequestGlyph.pullRequest className="size-3" />
                {openPullRequests.map((pr) => `#${pr.number}`).join(" ")}
              </span>
            ) : null}
          </span>
        </button>
        {shell === undefined ? null : <AskBox shell={shell} />}
      </div>
      {node.children.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-2 border-l border-border pl-3">
          {node.children.map((child) => (
            <AgentCard key={child.key} node={child} nowMs={nowMs} shellByKey={shellByKey} />
          ))}
          {node.hiddenChildren > 0 ? (
            <li className="text-2xs text-muted-foreground">
              {gt`and ${{ count: node.hiddenChildren }} quiet`}
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/** Keeps the families of these threads loaded, so idle and finished helpers have rows. */
function useHouseFamilies(environmentId: EnvironmentId, threadIds: ReadonlyArray<string>) {
  const key = threadIds.toSorted().join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the house's thread families in the thread family registry while the board is open
  useEffect(() => {
    if (key === "") return;
    const releases = key
      .split("\n")
      .map((threadId) =>
        threadFamilies.mount(appAtomRegistry, environmentId, threadId as ThreadId),
      );
    return () => {
      for (const release of releases) release();
    };
  }, [environmentId, key]);
}

/** One lead's task record, cut to its open rows. */
function LeadRecord({
  lead,
  environmentId,
  cwd,
  nowMs,
}: {
  readonly lead: HouseLead;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const file = useHostFile(environmentId, cwd, lead.record);
  const rows =
    file.contents === null
      ? null
      : openRecordRows(file.contents, {
          nowMs,
          stalledLabel: gt({ context: "a task nobody has updated for hours" })`Stalled`,
        });
  return (
    <section className="flex flex-col gap-1.5" data-house-lead={lead.name}>
      <h3 className="flex items-baseline gap-2 text-sm font-medium text-foreground">
        <span className="min-w-0 truncate">{lead.name}</span>
        {rows === null ? null : (
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {gt`${{ open: rows.open }} open of ${{ total: rows.total }}`}
          </span>
        )}
        {rows === null || rows.stalled === 0 ? null : (
          <span className="shrink-0 text-xs font-medium text-destructive">
            {gt`${{ count: rows.stalled }} stalled`}
          </span>
        )}
      </h3>
      {rows !== null && rows.open > 0 ? (
        <ChatMarkdown cwd={cwd} environmentId={environmentId} text={rows.markdown} />
      ) : (
        <p className="text-xs text-muted-foreground">
          {file.loading
            ? gt`Loading the task record…`
            : lead.record === null
              ? gt`No task record in fleet.json.`
              : file.contents === null
                ? gt`No task record at ${{ path: lead.record }} yet.`
                : rows === null
                  ? gt`The record has no task table.`
                  : gt`Nothing open.`}
        </p>
      )}
    </section>
  );
}

/** A house's agents as a tree under its leads, beside each lead's open tasks. */
export function HouseBoard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00Z`);
  const project =
    projects.find(
      (candidate) =>
        candidate.environmentId === props.environmentId && candidate.id === props.projectId,
    ) ?? null;
  const cwd = project?.workspaceRoot ?? null;
  const fleetFile = useHostFile(props.environmentId, cwd, FLEET_FILE_PATH);
  const fleet = parseHouseFleet(fleetFile.contents);
  const house = project === null ? null : houseOfProject(fleet, project.title);
  const leads = house === null ? [] : houseLeads(fleet, house);
  const leadThreadIds = new Set(
    leads.flatMap((lead) => (lead.threadId === null ? [] : [lead.threadId])),
  );
  const sinceMs = nowMs - HOUSE_RECENT_MS;

  const houseProjectIds = new Set(
    projects
      .filter(
        (candidate) =>
          candidate.environmentId === props.environmentId &&
          house !== null &&
          houseOfProject(fleet, candidate.title) === house,
      )
      .map((candidate) => candidate.id),
  );
  const environmentShells = shells.filter(
    (shell) => shell.environmentId === props.environmentId && isFleetShell(shell),
  );
  const houseShells = selectHouseThreads({
    threads: environmentShells,
    projectIds: houseProjectIds,
    leadThreadIds,
  });
  useHouseFamilies(props.environmentId, [
    ...new Set([
      ...leadThreadIds,
      ...houseShells
        .filter((shell) => Date.parse(shell.updatedAt) >= sinceMs)
        .map((shell) => shell.lineage.rootThreadId),
    ]),
  ]);
  const view = buildFleetView(
    [
      {
        environmentId: props.environmentId,
        label: house ?? "",
        reach: CONNECTED,
        state: "ready",
        error: null,
        threads: recentHouseThreads(houseShells.map(fleetThreadFromShell), {
          leadThreadIds,
          sinceMs,
        }),
      },
    ],
    {
      quietOwnerLimit: Number.POSITIVE_INFINITY,
      quietChildLimit: Number.POSITIVE_INFINITY,
      settledOwners: true,
    },
  );
  const machine = view.machines[0];
  const owners = (machine?.owners ?? []).toSorted(
    (left, right) =>
      Number(leadThreadIds.has(right.thread.threadId)) -
      Number(leadThreadIds.has(left.thread.threadId)),
  );
  const shellByKey = new Map(
    houseShells.map((shell) => [`${shell.environmentId}\n${shell.id}`, shell] as const),
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {house ?? project?.title ?? gt`House`}
          </span>
          {machine ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              {gt`${{ working: machine.working }} working · ${{ waiting: machine.attention }} waiting on you`}
            </span>
          ) : null}
        </WorkspacePageHeader>
        <div
          className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-2 lg:overflow-hidden"
          data-testid="house-board"
        >
          <section className="flex min-h-0 flex-col gap-2 p-4 lg:overflow-y-auto">
            <h2 className="text-2xs font-medium text-muted-foreground uppercase">{gt`Agents · last 24 h`}</h2>
            {owners.length === 0 ? (
              <p className="text-sm text-muted-foreground">{gt`No agents are running here.`}</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {owners.map((node) => (
                  <AgentCard key={node.key} node={node} nowMs={nowMs} shellByKey={shellByKey} />
                ))}
                {machine !== undefined && machine.hiddenOwners > 0 ? (
                  <li className="text-2xs text-muted-foreground">
                    {gt`and ${{ count: machine.hiddenOwners }} quiet`}
                  </li>
                ) : null}
              </ul>
            )}
          </section>
          <section className="flex min-h-0 flex-col gap-2 border-t border-border p-4 lg:overflow-y-auto lg:border-t-0 lg:border-l">
            <h2 className="text-2xs font-medium text-muted-foreground uppercase">
              {gt`Open tasks by lead`}
            </h2>
            {leads.length === 0 || cwd === null ? (
              <p className="text-sm text-muted-foreground">
                {fleetFile.loading
                  ? gt`Loading the task record…`
                  : gt`This house has no lead in fleet.json.`}
              </p>
            ) : (
              <div className="flex flex-col gap-5">
                {leads.map((lead) => (
                  <LeadRecord
                    cwd={cwd}
                    environmentId={props.environmentId}
                    key={`${lead.name}\n${lead.threadId ?? ""}`}
                    lead={lead}
                    nowMs={nowMs}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}
