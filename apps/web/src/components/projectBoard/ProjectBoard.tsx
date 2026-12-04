import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  LayoutGridIcon,
  PinIcon,
} from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import type { ProjectBoardCard, ProjectBoardThreadState } from "./projectBoard.logic";

const PROJECT_BOARD_KEY = "t3code:sidebar:project-board";
const CARD_THREAD_LIMIT = 5;

/** Level one of the sidebar: a card per pinned project, on until turned off here. */
export function useProjectBoardEnabled() {
  return useLocalStorage(PROJECT_BOARD_KEY, true, Schema.Boolean);
}

export function ProjectBoard(props: {
  readonly cards: readonly ProjectBoardCard[];
  readonly topThreads: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly state: ProjectBoardThreadState | null;
  }>;
  readonly onOpenCard: (card: ProjectBoardCard) => void;
  readonly onOpenThread: (thread: EnvironmentThreadShell) => void;
  readonly onShowList: () => void;
}) {
  const gt = useGT();
  return (
    <section className="flex flex-col gap-2 px-2 pb-2" data-testid="sidebar-project-board">
      {props.topThreads.length > 0 ? (
        <ul className="flex flex-col" data-testid="sidebar-project-board-top">
          {props.topThreads.map(({ thread, state }) => (
            <li key={`${thread.environmentId}:${thread.id}`}>
              <button
                type="button"
                onClick={() => props.onOpenThread(thread)}
                className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-card/40 px-2.5 py-2 text-left text-sm font-medium hover:bg-accent"
              >
                <PinIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{thread.title}</span>
                {state === null ? null : (
                  <span
                    role="img"
                    aria-label={state === "waiting" ? gt`waiting` : gt`working`}
                    className={cn(
                      "ml-auto size-1.5 shrink-0 rounded-full",
                      state === "waiting" ? "bg-warning" : "bg-success",
                    )}
                  />
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-between px-2">
        <h3 className="text-2xs font-medium text-muted-foreground uppercase">{gt`Projects`}</h3>
        <button
          type="button"
          onClick={props.onShowList}
          className="rounded px-1 text-2xs text-muted-foreground hover:text-foreground"
        >
          {gt`Show all threads`}
        </button>
      </div>
      {props.cards.map((card) => {
        const name = card.group?.displayName ?? gt`Everything else`;
        const working = card.threads.filter((entry) => entry.state === "working").length;
        const waiting = card.threads.length - working;
        const hidden = card.threads.length - CARD_THREAD_LIMIT;
        return (
          <div
            key={card.key}
            className="rounded-lg border border-border bg-card/40"
            data-project-board-card={card.key}
          >
            <button
              type="button"
              onClick={() => props.onOpenCard(card)}
              className="flex w-full min-w-0 items-center gap-2 rounded-t-lg px-2.5 py-2 text-left hover:bg-accent"
            >
              {card.group ? (
                <ProjectFavicon project={card.group} className="size-4 shrink-0" />
              ) : (
                <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{name}</span>
                <span className="truncate text-2xs text-muted-foreground">
                  {gt`${{ working }} working · ${{ waiting }} waiting · ${{ open: card.openCount }} open`}
                </span>
              </span>
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
            </button>
            {card.threads.length > 0 ? (
              <ul className="flex flex-col border-t border-border py-1">
                {card.threads.slice(0, CARD_THREAD_LIMIT).map(({ thread, state }) => (
                  <li key={`${thread.environmentId}:${thread.id}`}>
                    <button
                      type="button"
                      onClick={() => props.onOpenThread(thread)}
                      className="flex w-full min-w-0 items-center gap-1.5 px-2.5 py-1 text-left text-sm hover:bg-accent"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          state === "waiting" ? "bg-warning" : "bg-success",
                        )}
                      />
                      <span className="min-w-0 truncate">{thread.title}</span>
                      <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                        {state === "waiting" ? gt`waiting` : gt`working`}
                      </span>
                    </button>
                  </li>
                ))}
                {hidden > 0 ? (
                  <li>
                    <button
                      type="button"
                      onClick={() => props.onOpenCard(card)}
                      className="w-full px-2.5 py-1 text-left text-2xs text-muted-foreground hover:text-foreground"
                    >
                      {gt`${{ hidden }} more`}
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

/** Above level two: back to the cards. When the board is off, a way to turn it back on. */
export function ProjectBoardNav(props: {
  readonly scoped: boolean;
  readonly onBack: () => void;
  readonly onShowBoard: () => void;
  readonly boardEnabled: boolean;
}) {
  const gt = useGT();
  if (props.boardEnabled && props.scoped) {
    return (
      <div className="px-2 pb-1">
        <button
          type="button"
          onClick={props.onBack}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronLeftIcon className="size-3.5" />
          {gt`All projects`}
        </button>
      </div>
    );
  }
  if (!props.boardEnabled && !props.scoped) {
    return (
      <div className="px-2 pb-1">
        <button
          type="button"
          onClick={props.onShowBoard}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <LayoutGridIcon className="size-3.5" />
          {gt`Project cards`}
        </button>
      </div>
    );
  }
  return null;
}
