import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  encodeThreadHistoryCursor,
  selectHistoryPageFromCursor,
  selectRecentTimelineWindow,
  THREAD_HISTORY_PAGE_POLICY,
  OLDER_THREAD_USER_TURN_LIMIT,
} from "./threadHistoryPaging.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";
const layer = ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect.each(["turns", "items", "wakes"] as const)(
  "keyset history matches the canonical %s timeline and uses the ordinal index",
  (mode) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = DateTime.makeUnsafe("2026-10-20T00:00:00.000Z");
      const threadId = ThreadId.make("thread:history-keyset:" + mode);
      const providerInstanceId = ProviderInstanceId.make("codex");
      yield* store.apply({
        id: EventId.make("event:history-thread:" + mode),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          id: threadId,
          projectId: ProjectId.make("project:history-keyset"),
          title: "History paging fixture",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
        },
      });
      for (let index = 0; index < 1200; index++) {
        const base = {
          id: TurnItemId.make("item:" + mode + ":" + index),
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: index + 1,
          status: "completed" as const,
          title: "Fixture item",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        };
        const item: OrchestrationV2TurnItem =
          mode !== "items" && index % (mode === "wakes" ? 400 : 10) === 0
            ? {
                ...base,
                type: "user_message",
                messageId: MessageId.make("message:" + mode + ":" + index),
                text: "User turn",
                attachments: [],
                inputIntent: "turn_start",
                createdBy: "user",
                creationSource: "web",
              }
            : mode === "wakes" && index % 2 === 0
              ? {
                  ...base,
                  type: "notification",
                  runId: RunId.make("run:wake:" + Math.floor(index / 600)),
                  source: { kind: "system" },
                  outcome: "completed",
                  summary: "Wake",
                }
              : {
                  ...base,
                  type: "command_execution",
                  input: "echo fixture",
                  output: "fixture output",
                };
        yield* store.apply({
          id: EventId.make("event:item:" + mode + ":" + index),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: item,
        });
      }
      const snapshot = yield* store.getThreadSnapshot(threadId);
      const statements: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (time, exit) => {
            end(time, exit);
            const query = span.attributes.get("db.query.text");
            if (typeof query === "string") statements.push(query);
          };
          return span;
        },
      });
      for (const position of [1111, 610, 20]) {
        const anchor = snapshot.projection.visibleTurnItems[position]!;
        const cursor = encodeThreadHistoryCursor({
          snapshotSequence: snapshot.snapshotSequence,
          sourceThreadId: anchor.sourceThreadId,
          sourceItemId: anchor.sourceItemId,
          position: anchor.position,
        });
        for (const throughEntryId of [
          undefined,
          snapshot.projection.visibleTurnItems[Math.max(0, position - 365)]!.sourceItemId,
        ]) {
          for (const conversationOnly of [false, true]) {
            const page = yield* store
              .getThreadHistoryPage(threadId, cursor, throughEntryId, conversationOnly)
              .pipe(Effect.withTracer(tracer));
            const selected = selectHistoryPageFromCursor({
              items: snapshot.projection.visibleTurnItems.map((row) => ({
                ...row,
                canonicalPosition: row.position,
              })),
              cursor,
              snapshotSequence: snapshot.snapshotSequence,
              rowEncodedBytes: () => 0,
              throughEntryId,
            });
            const hasUserTurns = snapshot.projection.visibleTurnItems
              .slice(0, position)
              .some(
                (row) =>
                  row.item.type === "user_message" &&
                  row.item.createdBy === "user" &&
                  row.item.inputIntent === "turn_start",
              );
            const projected = selected.items.map((row) => ({
              position: row.canonicalPosition,
              visibility: row.visibility,
              sourceThreadId: row.sourceThreadId,
              sourceItemId: row.sourceItemId,
              item: projectTurnItemForWire(row.item),
            }));
            const filtered = conversationOnly
              ? projected.filter(
                  (row) =>
                    !["command_execution", "reasoning", "file_change", "dynamic_tool"].includes(
                      row.item.type,
                    ),
                )
              : projected;
            if (hasUserTurns) {
              assert.deepEqual(page, {
                nextCursor: selected.nextCursor,
                hasMoreHistory: selected.hasMoreHistory,
                snapshotSequence: snapshot.snapshotSequence,
                items: filtered.map((row, position) => ({ ...row, position })),
              });
            } else {
              const bounded = selectRecentTimelineWindow({
                items: projected,
                snapshotSequence: snapshot.snapshotSequence,
                policy: {
                  ...THREAD_HISTORY_PAGE_POLICY,
                  maxUserTurns: OLDER_THREAD_USER_TURN_LIMIT,
                  maxItems:
                    THREAD_HISTORY_PAGE_POLICY.maxItems * (throughEntryId === undefined ? 1 : 2),
                },
              });
              assert.deepEqual(
                page.items,
                conversationOnly
                  ? bounded.items.filter(
                      (row) =>
                        !["command_execution", "reasoning", "file_change", "dynamic_tool"].includes(
                          row.item.type,
                        ),
                    )
                  : bounded.items,
              );
              assert.equal(page.hasMoreHistory, bounded.hasMoreHistory || selected.hasMoreHistory);
              assert.equal(
                page.nextCursor,
                bounded.hasMoreHistory ? bounded.nextCursor : selected.nextCursor,
              );
            }
          }
        }
      }
      const keyset = statements.find((query) => query.includes("notification_turn_start"));
      assert.isDefined(keyset);
      const plan = yield* sql.unsafe<{ parent: number; detail: string }>(
        "EXPLAIN QUERY PLAN " + keyset,
      );
      assert.match(
        plan.map((row) => row.detail).join("\n"),
        /SEARCH item USING INDEX orchestration_v2_projection_turn_items_thread_ordinal_idx/,
      );
      assert.notInclude(
        plan.filter((row) => row.parent === 0).map((row) => row.detail),
        "USE TEMP B-TREE FOR ORDER BY",
      );
      assert.isFalse(
        statements.some((query) =>
          /FROM orchestration_v2_projection_turn_items WHERE thread_id = \?\s+ORDER BY ordinal ASC, turn_item_id ASC/.test(
            query,
          ),
        ),
      );
    }).pipe(Effect.provide(layer)),
);
