import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import {
  HttpBody,
  HttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: the composer's mic. The browser posts the recording here and we hand it
    to Agent Base's voice service (the one its own chats dictate through:
    Groq Whisper, key held by Agent Base). Agent Base sends no CORS headers, so
    the browser cannot call it from SISO Code's origin; this route also makes
    the mic work from remote clients. Body: raw audio. Reply: `{ text }`. */
export const SISO_VOICE_TRANSCRIBE_PATH = "/api/siso/voice/transcribe";
const AGENT_BASE_TRANSCRIBE = `${process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401"}/api/voice/transcribe`;
const MAX_BYTES = 24 * 1024 * 1024;

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

export const layerSisoVoiceRoute = HttpRouter.add(
  "POST",
  SISO_VOICE_TRANSCRIBE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationOperateScope)) {
      return reply(401, { error: "Not signed in to this environment." });
    }
    const audio = yield* request.arrayBuffer.pipe(Effect.option);
    if (audio._tag === "None" || audio.value.byteLength === 0) {
      return reply(400, { error: "No recording." });
    }
    if (audio.value.byteLength > MAX_BYTES) return reply(413, { error: "Recording too long." });
    const httpClient = yield* HttpClient.HttpClient;
    const contentType = request.headers["content-type"] ?? "application/octet-stream";
    return yield* httpClient
      .post(AGENT_BASE_TRANSCRIBE, {
        body: HttpBody.uint8Array(new Uint8Array(audio.value), contentType),
      })
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.json, (body) => reply(response.status, body)),
        ),
        Effect.timeout(Duration.seconds(60)),
        Effect.orElseSucceed(() =>
          reply(502, { error: "Agent Base's voice service is not answering on 127.0.0.1:5401." }),
        ),
      );
  }),
);
