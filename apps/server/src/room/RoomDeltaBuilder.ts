import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  Room,
  RoomEntry,
  RoomMember,
  RoomMemberLiveView,
} from "@t3tools/contracts";

const MAX_LEAD_SHADOW_CHARS = 4_800;
const MAX_DELTA_CHARS = 9_000;
const MAX_SINGLE_ENTRY_CHARS = 1_800;

function compactLine(text: string, maxChars = 260): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 3)}...`;
}

function summarizeLeadTurnItem(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "user_message":
      return `User prompt: ${compactLine(item.text, 360)}`;
    case "assistant_message":
      return `Lead reply: ${compactLine(item.text, 360)}`;
    case "proposed_plan":
      return `Plan: ${compactLine(item.markdown, 360)}`;
    case "todo_list": {
      const done = item.steps.filter((t) => t.status === "completed").length;
      const preview = item.steps
        .slice(0, 6)
        .map(
          (t) =>
            `${t.status === "completed" ? "[x]" : t.status === "running" ? "[~]" : "[ ]"} ${compactLine(t.text, 80)}`,
        )
        .join("; ");
      return `Todos (${done}/${item.steps.length}): ${preview}`;
    }
    case "file_change": {
      const files = item.changes?.length
        ? item.changes.map((c) => c.path).join(", ")
        : item.fileName;
      return `File change (${item.status}): ${compactLine(files, 240)}`;
    }
    case "command_execution": {
      const status =
        item.exitCode !== undefined && item.exitCode !== null
          ? `exit=${item.exitCode}`
          : item.status;
      return `Command [${status}]: ${compactLine(item.input, 200)}`;
    }
    case "error":
      return `Error: ${compactLine(item.failure.message, 240)}`;
    case "subagent":
      return `Subagent (${item.status}): ${compactLine(item.title ?? item.subagentId, 160)}`;
    default:
      return null;
  }
}

export function isRunLive(run: Pick<OrchestrationV2Run, "status">): boolean {
  return (
    run.status === "preparing" ||
    run.status === "queued" ||
    run.status === "starting" ||
    run.status === "running" ||
    run.status === "waiting"
  );
}

/**
 * Builds a live mid-turn shadow digest of the room lead (or any cooking member) from T3's live
 * ProjectionStore records — giving advisors full visibility into what prompt @lead received,
 * what files/commands it is touching right now, and how to read deeper with `t3_thread_read`.
 */
export function buildLeadLiveShadowDigest(input: {
  readonly leadMember: Pick<RoomMember, "handle" | "threadId" | "letCook">;
  readonly thread: Pick<OrchestrationV2AppThread, "id" | "title" | "branch" | "worktreePath">;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): { readonly digest: string; readonly activeSummary: string | null } {
  const sortedRuns = [...input.runs].toSorted((a, b) => a.ordinal - b.ordinal);
  const latestRun = sortedRuns.at(-1);
  const liveRun = [...sortedRuns].reverse().find(isRunLive);
  const visibleItems = input.turnItems.filter((item) => {
    const run = sortedRuns.find((r) => r.id === item.runId);
    return run === undefined || run.status !== "rolled_back";
  });

  // Always preserve the very first user prompt so advisors know the core mission.
  const firstUserPrompt = visibleItems.find((item) => item.type === "user_message");

  // Build concise live summary string for the UI roster pill.
  let activeSummary: string | null = null;
  if (liveRun !== undefined) {
    const liveItems = visibleItems.filter((item) => item.runId === liveRun.id);
    const lastMeaningful = [...liveItems]
      .reverse()
      .find(
        (item) =>
          item.type === "file_change" ||
          item.type === "command_execution" ||
          item.type === "proposed_plan" ||
          item.type === "todo_list" ||
          item.type === "subagent" ||
          item.type === "assistant_message",
      );
    activeSummary =
      lastMeaningful !== undefined
        ? (summarizeLeadTurnItem(lastMeaningful) ?? `Run #${liveRun.ordinal} (${liveRun.status})`)
        : `Run #${liveRun.ordinal} (${liveRun.status})`;
  }

  const headerLines = [
    `Lead: @${input.leadMember.handle} | threadId=${input.thread.id} | status=${liveRun ? `COOKING (${liveRun.status}, run #${liveRun.ordinal})` : latestRun ? `IDLE (last run #${latestRun.ordinal}: ${latestRun.status})` : "IDLE"}`,
    ...(input.thread.branch || input.thread.worktreePath
      ? [
          `Workspace: branch=${input.thread.branch ?? "(default)"} worktree=${input.thread.worktreePath ?? "(project root)"}`,
        ]
      : []),
  ];

  if (firstUserPrompt !== undefined && firstUserPrompt.type === "user_message") {
    headerLines.push(`Original lead goal: ${compactLine(firstUserPrompt.text, 500)}`);
  }

  // Collect recent activity from tail backwards up to char budget.
  const footer = `To inspect full stdout, diffs, or earlier turns of @${input.leadMember.handle}, call t3_thread_read({ threadId: "${input.thread.id}", view: "activity" }) without waking @${input.leadMember.handle}.`;
  const fixedLen = headerLines.join("\n").length + footer.length + 64;
  let remaining = Math.max(400, MAX_LEAD_SHADOW_CHARS - fixedLen);

  const recentLines: string[] = [];
  let truncatedEarlier = false;
  for (let i = visibleItems.length - 1; i >= 0; i -= 1) {
    const item = visibleItems[i]!;
    if (firstUserPrompt !== undefined && item.id === firstUserPrompt.id) continue;
    const summary = summarizeLeadTurnItem(item);
    if (summary === null) continue;
    const line = `- ${summary}`;
    if (line.length + 1 > remaining) {
      truncatedEarlier = true;
      break;
    }
    recentLines.unshift(line);
    remaining -= line.length + 1;
  }

  const bodyLines = [
    ...headerLines,
    ...(recentLines.length > 0
      ? [
          "",
          "Recent & in-flight lead steps:",
          ...(truncatedEarlier ? ["- (earlier steps omitted; use t3_thread_read)"] : []),
          ...recentLines,
        ]
      : []),
    "",
    footer,
  ];

  return {
    digest: bodyLines.join("\n"),
    activeSummary,
  };
}

/** Filters Room Ledger entries visible to `memberHandle` since `afterSeq`. */
export function visibleDeltaEntriesForMember(input: {
  readonly entries: ReadonlyArray<RoomEntry>;
  readonly memberHandle: string;
  readonly afterSeq: number;
  readonly excludeEntryId?: string | undefined;
}): ReadonlyArray<RoomEntry> {
  const handleLower = input.memberHandle.toLowerCase();
  return input.entries.filter((entry) => {
    if (entry.seq <= input.afterSeq) return false;
    if (input.excludeEntryId !== undefined && entry.id === input.excludeEntryId) return false;
    if (entry.visibility === "room") return true;
    return (
      entry.fromHandle.toLowerCase() === handleLower ||
      entry.toHandles.some((h) => h.toLowerCase() === handleLower)
    );
  });
}

function formatEntryForDelta(entry: RoomEntry): string {
  const targetLabel =
    entry.toHandles.length > 0 ? ` → ${entry.toHandles.map((h) => `@${h}`).join(", ")}` : "";
  const visTag = entry.visibility === "private" ? " [PRIVATE]" : "";
  const kindTag =
    entry.kind === "handoff_proposal"
      ? " [PROPOSED HANDOFF]"
      : entry.kind === "lead_milestone"
        ? " [LEAD MILESTONE]"
        : entry.kind === "whiteboard_update"
          ? " [WHITEBOARD]"
          : "";
  const body =
    entry.text.length <= MAX_SINGLE_ENTRY_CHARS
      ? entry.text
      : `${entry.text.slice(0, MAX_SINGLE_ENTRY_CHARS - 24)}... [truncated; use t3_room_read]`;
  return `[#${entry.seq}] ${entry.fromHandle}${targetLabel}${visTag}${kindTag}: ${body}`;
}

/**
 * Builds the prompt-cache-safe user-turn envelope injected when waking a specific Room member.
 * Only appends entries newer than `member.lastSeenRoomSeq` (never mutates system prompts or
 * replays full history), while giving advisors live awareness of a cooking `@lead`.
 */
export function buildMemberWakePrompt(input: {
  readonly room: Room;
  readonly targetMember: RoomMember;
  readonly members: ReadonlyArray<RoomMemberLiveView>;
  readonly unreadEntries: ReadonlyArray<RoomEntry>;
  readonly leadShadowDigest: string | null;
  readonly triggerSender: string;
  readonly triggerVisibility: "room" | "private";
  readonly triggerText: string;
  readonly isFirstRoomTurn: boolean;
}): string {
  const sections: string[] = [];

  const rosterLines = input.members.map((m) => {
    const flags = [
      m.role,
      m.writeAccess === "read_only" ? "READ-ONLY" : "READ-WRITE",
      m.status.toUpperCase(),
      ...(m.letCook ? ["LET-COOK"] : []),
      ...(m.groups.length > 0 ? [`groups:${m.groups.join(",")}`] : []),
    ];
    return `- @${m.handle} (${flags.join(" · ")}) [threadId=${m.threadId}]`;
  });

  const policyRule =
    input.room.wakePolicy === "human_only"
      ? "Wake policy is HUMAN-ONLY: your reply posts passively to the Room Ledger and wakes nobody. To suggest waking another member, use `t3_room_post` with `wake: 'propose'` or tell the user."
      : input.room.wakePolicy === "bench_only"
        ? `Wake policy is BENCH-ONLY (Let Lead Cook): you may collaborate with non-lead bench members via \`t3_room_post\` (\`wake: 'respect_policy'\`, remaining hops: ${Math.max(0, input.room.hopBudgetPerHumanTurn - input.room.hopsUsedSinceHuman)}), but NEVER interrupt @lead or any LET-COOK member. Use \`t3_room_feed_lead\` to pin or queue findings for @lead.`
        : `Wake policy is ASSISTED (remaining hops this human turn: ${Math.max(0, input.room.hopBudgetPerHumanTurn - input.room.hopsUsedSinceHuman)}): avoid chatter/acks; respect LET-COOK locks.`;

  const writeGuard =
    input.targetMember.writeAccess === "read_only"
      ? "CRITICAL WRITE GUARD: You are a READ-ONLY advisor sharing @lead's worktree. Do NOT modify files, run mutating commands, or commit; inspect, search, verify, and advise only."
      : "You have READ-WRITE access on your workspace.";

  sections.push(
    [
      `<t3_room_context room_id="${input.room.id}" title="${input.room.title.replace(/"/g, "'")}" your_handle="@${input.targetMember.handle}" role="${input.targetMember.role}">`,
      writeGuard,
      policyRule,
      ...(input.targetMember.rolePrompt.trim().length > 0
        ? [`Your role focus: ${input.targetMember.rolePrompt.trim()}`]
        : []),
      ...(input.room.rules.trim().length > 0
        ? [`Room rules (user/agent customizable): ${input.room.rules.trim()}`]
        : []),
      "",
      "Room roster:",
      ...rosterLines,
    ].join("\n"),
  );

  if (input.room.whiteboard.trim().length > 0) {
    sections.push(`Pinned Room Whiteboard:\n${input.room.whiteboard.trim()}`);
  }

  // Always inject live lead shadow digest when waking a non-lead advisor so it sees what @lead
  // is currently doing mid-turn without interrupting @lead.
  if (input.targetMember.role !== "lead" && input.leadShadowDigest !== null) {
    sections.push(`Live Lead State (Glass-Wall Observation):\n${input.leadShadowDigest}`);
  }

  if (input.unreadEntries.length > 0) {
    const kept: string[] = [];
    let remaining = MAX_DELTA_CHARS;
    let omittedCount = 0;
    for (let i = input.unreadEntries.length - 1; i >= 0; i -= 1) {
      const formatted = formatEntryForDelta(input.unreadEntries[i]!);
      if (formatted.length + 1 > remaining) {
        omittedCount = i + 1;
        break;
      }
      kept.unshift(formatted);
      remaining -= formatted.length + 1;
    }
    sections.push(
      [
        `New Room Ledger entries since your last turn (cursor #${input.targetMember.lastSeenRoomSeq}):`,
        ...(omittedCount > 0
          ? [
              `(${omittedCount} earlier unread entries omitted. Call t3_room_read({ afterSeq: ${input.targetMember.lastSeenRoomSeq} }) if needed.)`,
            ]
          : []),
        ...kept,
      ].join("\n"),
    );
  } else if (input.isFirstRoomTurn) {
    sections.push(
      `Room tools available: t3_room_read, t3_room_post, t3_room_feed_lead, t3_room_manage.`,
    );
  }

  const visNotice =
    input.triggerVisibility === "private"
      ? " (PRIVATE DM: other room members will NOT see this message or your reply unless you explicitly share to the room)"
      : " (Glass-Wall: other room members stay asleep right now, and will see your reply passively on their next wake)";

  sections.push(
    `</t3_room_context>\n\n[Room message from ${input.triggerSender} to @${input.targetMember.handle}${visNotice}]\n${input.triggerText}`,
  );

  return sections.join("\n\n");
}
