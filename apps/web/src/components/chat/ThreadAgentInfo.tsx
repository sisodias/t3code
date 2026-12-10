import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  summarizeThreadSubagents,
  summarizeThreadTokens,
  type ThreadDetailsInfoInput,
} from "./threadInfo.logic";

export type { ThreadDetailsInfoInput, ThreadDetailsInfoThread } from "./threadInfo.logic";

/**
 * Auto-populated collapsible thread telemetry inside Toggle Thread Details:
 * total tokens spent (input / cached / output / reasoning / other), subagents count,
 * spawned time, and any optional card written by the agent.
 */
export const ThreadDetailsInfo = memo(function ThreadDetailsInfo({
  info,
  compact,
}: {
  readonly info: ThreadDetailsInfoInput;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formattingLocale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const [expanded, setExpanded] = useState(false);

  const tokens = summarizeThreadTokens(info.providerTurns);
  const subagents = summarizeThreadSubagents(info.subagents, tokens.hasNativeSubagentUsage);
  const card = info.thread.agentCard ?? null;
  const createdAtIso = DateTime.formatIso(info.thread.createdAt);
  const spawnedRelative = formatRelativeTimeLabel(createdAtIso, undefined, messages);
  const spawnedExact = formatDateTimeTimestamp(createdAtIso, timestampFormat);

  const formatTok = (value: number) => formatContextWindowTokens(value, formattingLocale);
  const tokenHeadline =
    tokens.reportedTurnCount > 0
      ? `${formatTok(tokens.totalTokens)}${tokens.isPartial ? "+" : ""}`
      : "0";

  const subagentHeadline =
    subagents.total > 0
      ? subagents.active > 0
        ? `${subagents.total} (${subagents.active} active)`
        : `${subagents.total}`
      : subagents.hasNativeSubagentUsage
        ? gt`Native`
        : "0";

  const kindLabel =
    card?.lifespan === "standing"
      ? gt`Long-term agent`
      : card?.lifespan === "task"
        ? gt`One task`
        : info.thread.lineage.relationshipToParent === "subagent"
          ? gt`Delegated subagent`
          : info.thread.lineage.relationshipToParent === "fork"
            ? gt`Forked thread`
            : gt`Main thread`;

  const compactSummary =
    subagents.total > 0
      ? `${tokenHeadline} tok · ${subagents.total} sub`
      : `${tokenHeadline} tok · ${spawnedRelative}`;

  if (compact) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-info-heading"
        title={gt`Thread info`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div
          className="flex h-6 min-w-0 items-center justify-between gap-2 px-2.5 text-xs"
          data-thread-details-info
        >
          <span className="shrink-0 text-muted-foreground">{gt`Info`}</span>
          <span className="min-w-0 truncate tabular-nums text-foreground/80">{compactSummary}</span>
        </div>
      </ThreadDetailsSection>
    );
  }

  const inputDetails: string[] = [];
  if (tokens.cachedInputTokens > 0) {
    inputDetails.push(`${formatTok(tokens.cachedInputTokens)} cached`);
  }
  if (tokens.cacheCreationTokens > 0) {
    inputDetails.push(`${formatTok(tokens.cacheCreationTokens)} write`);
  }

  const outputDetails: string[] = [];
  if (tokens.reasoningTokens > 0) {
    outputDetails.push(`${formatTok(tokens.reasoningTokens)} reasoning`);
  }

  const subagentDetails: string[] = [];
  if (subagents.active > 0) subagentDetails.push(`${subagents.active} active`);
  if (subagents.completed > 0) subagentDetails.push(`${subagents.completed} done`);
  if (subagents.failed > 0) subagentDetails.push(`${subagents.failed} failed`);

  return (
    <ThreadDetailsSection
      headingId="thread-details-info-heading"
      title={gt`Thread info`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={expanded ? gt`Collapse thread info` : gt`Expand thread info`}
          data-thread-details-info-toggle
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="text-2xs font-medium tabular-nums text-muted-foreground">
            {tokenHeadline} tok
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      <div className="flex flex-col text-xs" data-thread-details-info>
        <button
          type="button"
          className="flex min-w-0 items-center justify-between gap-2 px-2.5 py-1 text-left transition-colors hover:bg-accent/40"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="min-w-0 truncate tabular-nums text-foreground/85">
            {subagents.total > 0
              ? `${subagents.total} ${subagents.total === 1 ? "subagent" : "subagents"} · ${spawnedRelative}`
              : `${tokens.turnCount} ${tokens.turnCount === 1 ? "turn" : "turns"} · ${spawnedRelative}`}
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground">{kindLabel}</span>
        </button>

        {expanded ? (
          <div
            className="flex flex-col gap-2 border-t border-border/50 px-2.5 py-2"
            data-thread-details-info-body
          >
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              <InfoRow label={gt`Spawned`} value={`${spawnedRelative} (${spawnedExact})`} />
              <InfoRow
                label={gt`Tokens`}
                value={
                  tokens.reportedTurnCount > 0
                    ? `${tokenHeadline} total · ${tokens.turnCount} ${tokens.turnCount === 1 ? "turn" : "turns"}`
                    : gt`No token data yet`
                }
                tabular
              />
              {tokens.reportedTurnCount > 0 ? (
                <>
                  <InfoRow
                    label={gt`Input`}
                    value={
                      inputDetails.length > 0
                        ? `${formatTok(tokens.inputTokens)} (${inputDetails.join(", ")})`
                        : formatTok(tokens.inputTokens)
                    }
                    tabular
                  />
                  <InfoRow
                    label={gt`Output`}
                    value={
                      outputDetails.length > 0
                        ? `${formatTok(tokens.outputTokens)} (${outputDetails.join(", ")})`
                        : formatTok(tokens.outputTokens)
                    }
                    tabular
                  />
                  {tokens.otherTokens > 0 ? (
                    <InfoRow label={gt`Other`} value={formatTok(tokens.otherTokens)} tabular />
                  ) : null}
                </>
              ) : null}
              <InfoRow
                label={gt`Subagents`}
                value={
                  subagentDetails.length > 0
                    ? `${subagents.total} (${subagentDetails.join(", ")})`
                    : subagentHeadline
                }
                tabular
              />
              {tokens.models.length > 0 ? (
                <InfoRow
                  label={tokens.models.length === 1 ? gt`Model` : gt`Models`}
                  value={tokens.models.join(", ")}
                  mono
                />
              ) : null}
            </dl>

            {card !== null ? (
              <div className="flex flex-col gap-1.5 border-t border-border/50 pt-2">
                <div className="font-medium text-foreground/90">{card.role}</div>
                {card.about ? (
                  <p className="whitespace-pre-wrap text-foreground/75 wrap-anywhere">
                    {card.about}
                  </p>
                ) : null}
                {card.now ? (
                  <CardBlock title={gt`Now`}>
                    <p className="text-foreground/85 wrap-anywhere">{card.now}</p>
                  </CardBlock>
                ) : null}
                {card.done?.length ? <CardList title={gt`Done`} lines={card.done} /> : null}
                {card.next?.length ? <CardList title={gt`Next`} lines={card.next} /> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
});

function InfoRow({
  label,
  value,
  tabular = false,
  mono = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly tabular?: boolean;
  readonly mono?: boolean;
}) {
  return (
    <>
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-end text-foreground/90 wrap-anywhere",
          tabular && "tabular-nums",
          mono && "font-mono text-2xs",
        )}
      >
        {value}
      </dd>
    </>
  );
}

function CardBlock({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
        {title}
      </div>
      {children}
    </div>
  );
}

function CardList({ title, lines }: { readonly title: string; readonly lines: readonly string[] }) {
  return (
    <CardBlock title={title}>
      <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto">
        {lines.map((line, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- lines can repeat and carry no id.
          <li key={index} className="text-foreground/75 wrap-anywhere">
            {line}
          </li>
        ))}
      </ul>
    </CardBlock>
  );
}
