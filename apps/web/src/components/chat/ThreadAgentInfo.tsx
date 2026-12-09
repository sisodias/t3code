import type { OrchestrationV2AppThread, ThreadPullRequestLink } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { GitBranchIcon, InfoIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { PULL_REQUEST_STATE_PRESENTATION } from "../pullRequest/pullRequestIcons";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

type InfoThread = Pick<
  OrchestrationV2AppThread,
  "title" | "agentCard" | "branch" | "pullRequests" | "lineage" | "createdAt"
>;

/** The header's Info button: what the agent says about itself, plus its tasks and pushes. */
export const ThreadAgentInfoControl = memo(function ThreadAgentInfoControl(props: {
  readonly thread: InfoThread;
  readonly taskList: TaskListPlan | null;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={<span className="flex shrink-0" />}
        label={gt`Agent info`}
        side="bottom"
      >
        <PopoverTrigger
          render={
            <Toggle
              className="shrink-0 [-webkit-app-region:no-drag]"
              pressed={open}
              aria-label={gt`Agent info`}
              variant="ghost"
              size="sm"
              data-agent-info-toggle
            />
          }
        >
          <InfoIcon className="size-4" />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup width="md" align="end" padding="compact">
        <ThreadAgentInfoContent thread={props.thread} taskList={props.taskList} />
      </PopoverPopup>
    </Popover>
  );
});

export function ThreadAgentInfoContent({
  thread,
  taskList,
}: {
  readonly thread: InfoThread;
  readonly taskList: TaskListPlan | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const card = thread.agentCard ?? null;
  const pullRequests = thread.pullRequests ?? [];
  const kind =
    card?.lifespan === "standing"
      ? gt`Long-term agent`
      : card?.lifespan === "task"
        ? gt`One task`
        : thread.lineage.relationshipToParent === "subagent"
          ? gt`Delegated task`
          : null;
  const updated = card
    ? gt`Updated ${{ when: formatRelativeTimeLabel(DateTime.formatIso(card.updatedAt), undefined, messages) }}`
    : gt`Started ${{ when: formatRelativeTimeLabel(DateTime.formatIso(thread.createdAt), undefined, messages) }}`;

  return (
    <div className="flex flex-col gap-3 text-xs" data-agent-info>
      <div className="flex flex-col gap-1 px-1">
        <div className="truncate font-semibold text-sm text-foreground">
          {card?.role ?? thread.title}
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
          {kind ? <span>{kind}</span> : null}
          {kind ? <span aria-hidden>·</span> : null}
          <span>{updated}</span>
        </div>
        {card?.about ? (
          <p className="whitespace-pre-wrap text-foreground/80 wrap-anywhere">{card.about}</p>
        ) : null}
      </div>

      {card?.now ? (
        <InfoSection title={gt`Now`}>
          <p className="px-1 text-foreground/90 wrap-anywhere">{card.now}</p>
        </InfoSection>
      ) : null}

      {taskList && taskList.steps.length > 0 ? (
        <ThreadDetailsTasks plan={taskList} compact={false} />
      ) : null}

      {card?.done?.length ? <InfoList title={gt`Done`} lines={card.done} /> : null}
      {card?.next?.length ? <InfoList title={gt`Next`} lines={card.next} /> : null}

      {thread.branch || pullRequests.length > 0 ? (
        <InfoSection title={gt`Pushed`}>
          <ul className="flex flex-col gap-1 px-1">
            {thread.branch ? (
              <li className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate font-mono">{thread.branch}</span>
              </li>
            ) : null}
            {pullRequests.map((pr) => (
              <PullRequestLine key={`${pr.host}/${pr.repository}#${pr.number}`} pr={pr} />
            ))}
          </ul>
        </InfoSection>
      ) : null}

      {card === null ? (
        <p className="px-1 text-muted-foreground/70">
          {gt`This agent has not written its card yet. Agents fill it in with t3_thread_update, action card.`}
        </p>
      ) : null}
    </div>
  );
}

function InfoSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="px-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
        {title}
      </h3>
      {children}
    </section>
  );
}

function InfoList({ title, lines }: { readonly title: string; readonly lines: readonly string[] }) {
  return (
    <InfoSection title={title}>
      <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto px-1">
        {lines.map((line, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- lines can repeat and carry no id.
          <li key={index} className="text-foreground/80 wrap-anywhere">
            {line}
          </li>
        ))}
      </ul>
    </InfoSection>
  );
}

function PullRequestLine({ pr }: { readonly pr: ThreadPullRequestLink }) {
  const m = useMessages();
  const state = pr.snapshot
    ? PULL_REQUEST_STATE_PRESENTATION[
        pr.snapshot.isDraft && pr.snapshot.state === "open" ? "draft" : pr.snapshot.state
      ]
    : PULL_REQUEST_STATE_PRESENTATION.open;
  return (
    <li className="flex min-w-0 items-center gap-1.5">
      <state.Icon aria-hidden className={cn("size-3.5 shrink-0", state.toneClassName)} />
      <a
        href={pr.url}
        target="_blank"
        rel="noreferrer"
        className="min-w-0 truncate text-foreground/90 hover:underline"
      >
        #{pr.number} {pr.snapshot?.title ?? pr.repository}
      </a>
      {pr.snapshot ? (
        <span className="shrink-0 text-muted-foreground">{m(state.label)}</span>
      ) : null}
    </li>
  );
}
