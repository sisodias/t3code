import { WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { RpcClient } from "effect/rpc";

export const makeWsRpcProtocolClient = RpcClient.make(WsRpcGroup);
type RpcClientFactory = typeof makeWsRpcProtocolClient;
export type WsRpcProtocolClient =
  RpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

// Pings go out every 5 seconds, and a server whose event loop is blocked stops
// answering them for up to about a minute. Allow 75 seconds without any frame
// before dropping the socket, so a stall does not force a reconnect.
export const PING_TIMEOUT = "75 seconds";
