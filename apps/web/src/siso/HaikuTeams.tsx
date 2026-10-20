// SISO: Haiku teams in the chat's right-hand details panel (Shaan, 20 Oct: "make the UI show a Haiku team differently
// in the T3 side, the nav on the right-hand side in the chats"). A haiku-team workflow run (~/.claude/workflows/
// haiku-team.js) is one subagent whose workflow phases are the teams; its agents are labelled `<team>:<n>` (workers),
// `<team>:owner`, `<team>:coach` and `<team>:check<n>` (refute pass). Everything here comes from the thread projection
// the server already keeps live (workflow.agents carry state, model, tokens, tool calls), so there is no new ingest.
import type {
  EnvironmentId,
  OrchestrationV2Subagent,
  OrchestrationV2WorkflowAgent,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { cn } from "../lib/utils";
import { useThreadProjection } from "../state/entities";

type Role = "worker" | "owner" | "coach" | "check";

interface TeamView {
  readonly name: string;
  readonly workers: OrchestrationV2WorkflowAgent[];
  readonly owner: OrchestrationV2WorkflowAgent | undefined;
  readonly coach: OrchestrationV2WorkflowAgent | undefined;
  readonly checks: OrchestrationV2WorkflowAgent[];
}

function roleOf(label: string): Role {
  const tail = label.slice(label.lastIndexOf(":") + 1);
  if (tail === "owner") return "owner";
  if (tail === "coach") return "coach";
  if (tail.startsWith("check")) return "check";
  return "worker";
}

function teamOf(agent: OrchestrationV2WorkflowAgent): string {
  const at = agent.label.lastIndexOf(":");
  return agent.phaseTitle ?? (at > 0 ? agent.label.slice(0, at) : "Team");
}

function groupTeams(agents: ReadonlyArray<OrchestrationV2WorkflowAgent>): TeamView[] {
  const teams = new Map<string, TeamView>();
  for (const agent of agents) {
    const name = teamOf(agent);
    const team = teams.get(name) ?? {
      name,
      workers: [],
      owner: undefined,
      coach: undefined,
      checks: [],
    };
    const role = roleOf(agent.label);
    // A retried or re-asked owner keeps the latest attempt.
    if (role === "owner") teams.set(name, { ...team, owner: agent });
    else if (role === "coach") teams.set(name, { ...team, coach: agent });
    else {
      (role === "check" ? team.checks : team.workers).push(agent);
      teams.set(name, team);
    }
  }
  return [...teams.values()];
}

/** The coach returns {score, lessons}; older runs may have no parsable result. */
function coachScore(coach: OrchestrationV2WorkflowAgent | undefined): number | null {
  if (!coach?.result) return null;
  try {
    const parsed = JSON.parse(coach.result) as { score?: unknown };
    return typeof parsed.score === "number" ? parsed.score : null;
  } catch {
    const match = /"score"\s*:\s*(\d+(?:\.\d+)?)/.exec(coach.result);
    return match ? Number(match[1]) : null;
  }
}

function kTokens(n: number | undefined): string {
  if (!n) return "–";
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

function seconds(ms: number | undefined): string {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}`;
}

const DOT: Record<OrchestrationV2WorkflowAgent["state"], string> = {
  queued: "bg-muted-foreground/40",
  running: "bg-info",
  completed: "bg-success",
  failed: "bg-error",
};

function AgentChip(props: { agent: OrchestrationV2WorkflowAgent; caption: string }) {
  const { agent } = props;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-2xs hover:bg-accent/40"
      data-siso-agent={agent.label}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", DOT[agent.state])} />
      <span className="min-w-0 flex-1 truncate">{props.caption}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {kTokens(agent.totalTokens)}
      </span>
      <span className="w-9 shrink-0 text-right tabular-nums text-muted-foreground/70">
        {seconds(agent.durationMs)}
      </span>
    </div>
  );
}

function TeamCard(props: { team: TeamView }) {
  const { team } = props;
  const done = team.workers.filter((a) => a.state === "completed").length;
  const tokens = [...team.workers, ...team.checks, team.owner, team.coach].reduce(
    (sum, a) => sum + (a?.totalTokens ?? 0),
    0,
  );
  const score = coachScore(team.coach);
  return (
    <div
      className="rounded-lg border border-border/60 bg-card/40 p-1.5"
      data-siso-haiku-team={team.name}
    >
      <div className="flex items-center gap-2 px-1.5 pb-1">
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{team.name}</span>
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
          {done}/{team.workers.length} · {kTokens(tokens)}
        </span>
        {score !== null ? (
          <span
            className={cn(
              "shrink-0 rounded px-1 text-2xs font-medium tabular-nums",
              score >= 7
                ? "bg-success/15 text-success-foreground"
                : "bg-warning/15 text-warning-foreground",
            )}
          >
            {score}/10
          </span>
        ) : null}
      </div>
      {team.owner ? <AgentChip agent={team.owner} caption="Owner · max" /> : null}
      <div className="ml-2 border-l border-border/50 pl-1">
        {team.workers.map((agent) => (
          <AgentChip
            key={agent.index}
            agent={agent}
            caption={`Haiku ${agent.label.slice(agent.label.lastIndexOf(":") + 1)}`}
          />
        ))}
        {team.checks.length ? (
          <div className="px-1.5 pt-0.5 text-2xs text-muted-foreground">
            {team.checks.filter((a) => a.state === "completed").length}/{team.checks.length}{" "}
            fact-checks
          </div>
        ) : null}
      </div>
      {team.coach ? <AgentChip agent={team.coach} caption="Coach" /> : null}
    </div>
  );
}

function isHaikuTeam(subagent: OrchestrationV2Subagent): boolean {
  return subagent.workflow?.name === "haiku-team";
}

export function SisoHaikuTeams(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const projection =
    useThreadProjection(scopeThreadRef(props.environmentId, props.threadId))?.projection ?? null;
  const runs = (projection?.subagents ?? []).filter(isHaikuTeam);
  if (!runs.length) return null;
  // Newest run first; older runs stay listed so their scores remain visible. Coach lessons go to
  // ~/SISO_Workspace/.agents/teams/IMPROVE.jsonl.
  const ordered = runs.toReversed();
  return (
    <ThreadDetailsSection
      headingId="siso-haiku-teams-heading"
      title="Haiku teams"
      data-siso-haiku-teams
    >
      <div className="flex flex-col gap-2">
        {ordered.map((run) => {
          const teams = groupTeams(run.workflow?.agents ?? []);
          const running = (run.workflow?.agents ?? []).some(
            (a) => a.state === "running" || a.state === "queued",
          );
          return (
            <div key={run.id} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 px-1.5 text-2xs text-muted-foreground">
                <span className={cn("size-1.5 rounded-full", running ? "bg-info" : "bg-success")} />
                <span className="min-w-0 flex-1 truncate">
                  {teams.length} team{teams.length === 1 ? "" : "s"} ·{" "}
                  {run.workflow?.agents.length ?? 0} Haikus
                </span>
                <span className="tabular-nums">{kTokens(run.workflow?.totalTokens)}</span>
              </div>
              {teams.map((team) => (
                <TeamCard key={team.name} team={team} />
              ))}
            </div>
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}
