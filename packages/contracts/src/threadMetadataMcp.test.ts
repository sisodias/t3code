import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ThreadMetadataMcpUpdateInput } from "./threadMetadataMcp.ts";

const decodeUpdate = Schema.decodeUnknownSync(ThreadMetadataMcpUpdateInput);

describe("ThreadMetadataMcpUpdateInput", () => {
  it("rejects malformed client request ids without normalizing valid keys", () => {
    const validKey = "metadata-\ud83d\ude80-1";
    assert.equal(
      decodeUpdate({ action: "regenerate_title", clientRequestId: validKey }).clientRequestId,
      validKey,
    );
    assert.throws(() =>
      decodeUpdate({ action: "regenerate_title", clientRequestId: "metadata-\ud800" }),
    );
    assert.throws(() =>
      decodeUpdate({ action: "regenerate_title", clientRequestId: "metadata-\udc00" }),
    );
  });

  it("takes a card only with the card action", () => {
    assert.deepEqual(decodeUpdate({ action: "card", card: { now: "Writing tests" } }).card, {
      now: "Writing tests",
    });
    assert.equal(decodeUpdate({ action: "card", card: null }).card, null);
    assert.throws(() => decodeUpdate({ action: "card" }));
    assert.throws(() => decodeUpdate({ action: "rename", title: "New", card: { now: "x" } }));
    assert.throws(() => decodeUpdate({ action: "card", card: { lifespan: "forever" } }));
  });
});
