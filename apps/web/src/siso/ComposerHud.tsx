// SISO: the composer HUD from Agent Base's input bar (siso/PLAN.md §3): how full the thread's context is, where it
// auto-compacts (settable per thread), the plan's 5-hour and weekly limits, and the mic that dictates into the box.
// Mounted by one `siso:` line in ChatComposer's footer.
import { AuthProvidersManageScope } from "@t3tools/contracts";
import type {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderOptionSelection,
  ServerProvider,
  ServerProviderUsageWindow,
  UnifiedSettings,
} from "@t3tools/contracts";
import { MicIcon, LoaderIcon, SquareIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../composerDraftStore";
import { type ContextWindowSnapshot, formatContextWindowTokens } from "../lib/contextWindow";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import { Switch } from "../components/ui/switch";
import { usePersistEnvironmentProviderInstanceMutation } from "../hooks/useSettings";
import { useEnvironmentScope } from "../state/session";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { composerFloatingLayerProps } from "../components/chat/composerEventScope";
import { AUTO_COMPACT_PRESETS, readAutoCompact, withAutoCompact } from "./autoCompact";
import { SisoPlans } from "./PlansCard";
import { SisoPromptBank } from "./PromptBank";

type Tone = "ok" | "warn" | "hot";
const toneOf = (pct: number): Tone => (pct >= 80 ? "hot" : pct >= 60 ? "warn" : "ok");

export function SisoComposerHud(props: {
  usage: ContextWindowSnapshot | null;
  environmentId: EnvironmentId;
  provider: ProviderDriverKind;
  instanceId: ProviderInstanceId;
  model: string;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  target: ComposerThreadTarget;
  providers: ReadonlyArray<ServerProvider>;
  settings: UnifiedSettings;
  getPrompt: () => string;
  setPrompt: (prompt: string) => void;
  insertPrompt: (text: string) => void;
}) {
  const status = props.providers.find((p) => p.instanceId === props.instanceId);
  const windows = status?.usageLimits?.windows ?? [];
  const session = windows.find((w) => w.kind === "session");
  const weekly = windows.find((w) => w.kind === "weekly");
  return (
    <div className="siso-hud" data-testid="siso-composer-hud">
      <ContextChip {...props} />
      {session || weekly ? (
        <PlansRings session={session} weekly={weekly} instanceId={props.instanceId} />
      ) : null}
      <SisoPromptBank getPrompt={props.getPrompt} insertPrompt={props.insertPrompt} />
      <SisoVoiceButton getPrompt={props.getPrompt} setPrompt={props.setPrompt} />
    </div>
  );
}

function ContextChip(props: Parameters<typeof SisoComposerHud>[0]) {
  const { usage } = props;
  const setProviderModelOptions = useComposerDraftStore((s) => s.setProviderModelOptions);
  const isClaude = props.provider === "claudeAgent";
  // An unconfigured default slot runs with the driver's default config (as in Settings > Providers).
  const instance = props.settings.providerInstances[props.instanceId] ?? { driver: props.provider };
  const instanceConfig = instance?.config as
    | { autoCompact?: boolean; autoCompactWindow?: string }
    | undefined;
  const instanceOn = instanceConfig?.autoCompact !== false;
  const instanceWindow = Number(instanceConfig?.autoCompactWindow ?? "");
  const threadWindow = readAutoCompact(props.modelOptions);
  // On at 250k unless the instance's switch is off; a thread's own point wins (apps/server/src/siso/autoCompact.ts).
  // Haiku threads compact at 100k unless they set their own point (server: SISO_HAIKU_AUTO_COMPACT).
  const haikuWindow = threadWindow === null && /haiku/i.test(props.model) ? 100_000 : null;
  const autoOn = instanceOn || threadWindow !== null || haikuWindow !== null;
  const compactAt =
    threadWindow ??
    haikuWindow ??
    (instanceOn ? (instanceWindow > 0 ? instanceWindow : 250_000) : null);
  const canManage = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  const persistInstance = usePersistEnvironmentProviderInstanceMutation(props.environmentId);
  const setInstance = (patch: { autoCompact?: boolean; autoCompactWindow?: string }) => {
    void persistInstance({
      operation: "upsert",
      instanceId: props.instanceId,
      instance: { ...instance, config: { ...instanceConfig, ...patch } },
    });
  };
  const max = usage?.maxTokens ?? null;
  const used = usage?.usedTokens ?? 0;
  const pct = usage?.usedPercentage ?? null;
  const tone = toneOf(compactAt ? (used / compactAt) * 100 : (pct ?? 0));
  const choose = useCallback(
    (tokens: number | null) =>
      setProviderModelOptions(
        props.target,
        props.provider,
        withAutoCompact(props.modelOptions, tokens),
        { instanceId: props.instanceId, model: props.model },
      ),
    [
      props.instanceId,
      props.model,
      props.modelOptions,
      props.provider,
      props.target,
      setProviderModelOptions,
    ],
  );
  const label = usage
    ? pct !== null
      ? `${Math.round(pct)}%`
      : formatContextWindowTokens(used)
    : "0%";
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={150}
        render={
          <button
            type="button"
            className={`siso-hud__chip is-${tone}`}
            aria-label={`Context ${label} used${compactAt ? `, compacts at ${formatContextWindowTokens(compactAt)}` : ""}`}
          >
            <span className="siso-hud__bar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
              {compactAt && max ? (
                <b style={{ left: `${Math.min(100, (compactAt / max) * 100)}%` }} />
              ) : null}
            </span>
            <span className="tabular-nums">{label}</span>
            <span className="siso-hud__muted">ctx</span>
          </button>
        }
      />
      <PopoverPopup
        {...composerFloatingLayerProps}
        tooltipStyle
        side="top"
        align="end"
        padding="none"
        width="lg"
      >
        <div className="siso-hud__pop">
          <div className="siso-hud__row">
            <b>Context</b>
            <span className="tabular-nums">
              {usage ? formatContextWindowTokens(used) : "nothing yet"}
              {max ? ` / ${formatContextWindowTokens(max)}` : ""}
              {pct !== null ? ` · ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%` : ""}
            </span>
          </div>
          <div className="siso-hud__row">
            <span>Auto-compacts at</span>
            <span className="tabular-nums">
              {!autoOn
                ? "Off · only Compact"
                : compactAt
                  ? `${formatContextWindowTokens(compactAt)}${max ? ` (${Math.round((compactAt / max) * 100)}%)` : ""}`
                  : "Claude's default"}
              {threadWindow
                ? " · this thread"
                : haikuWindow
                  ? " · Haiku"
                  : compactAt
                    ? " · instance"
                    : ""}
            </span>
          </div>
          {isClaude ? (
            <div className="siso-hud__row">
              <span>Auto-compact · {instance.displayName ?? "Claude"}</span>
              <Switch
                checked={instanceOn}
                disabled={!canManage}
                aria-label="Auto-compact for this instance"
                onCheckedChange={(checked) => setInstance({ autoCompact: Boolean(checked) })}
              />
            </div>
          ) : null}
          {isClaude && instanceOn ? (
            <div
              className="siso-hud__presets"
              role="group"
              aria-label="Auto-compact point for this instance"
            >
              <Button
                size="xs"
                variant={instanceWindow > 0 ? "outline" : "default"}
                disabled={!canManage}
                onClick={() => setInstance({ autoCompactWindow: "" })}
              >
                250k
              </Button>
              {AUTO_COMPACT_PRESETS.map((tokens) => (
                <Button
                  key={tokens}
                  size="xs"
                  variant={instanceWindow === tokens ? "default" : "outline"}
                  disabled={!canManage}
                  onClick={() => setInstance({ autoCompactWindow: String(tokens) })}
                >
                  {formatContextWindowTokens(tokens)}
                </Button>
              ))}
            </div>
          ) : null}
          {isClaude ? <div className="siso-hud__muted">This thread only:</div> : null}
          {isClaude ? (
            <div
              className="siso-hud__presets"
              role="group"
              aria-label="Auto-compact point for this thread"
            >
              <Button
                size="xs"
                variant={threadWindow === null ? "default" : "outline"}
                onClick={() => choose(null)}
              >
                Instance
              </Button>
              {AUTO_COMPACT_PRESETS.map((tokens) => (
                <Button
                  key={tokens}
                  size="xs"
                  variant={threadWindow === tokens ? "default" : "outline"}
                  onClick={() => choose(tokens)}
                >
                  {formatContextWindowTokens(tokens)}
                </Button>
              ))}
            </div>
          ) : null}
          {isClaude ? (
            <div className="siso-hud__muted">Applies from this thread's next turn.</div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** The thread's own 5-hour and weekly rings; hovering them shows every plan (PlansCard.tsx). */
function PlansRings(props: {
  session: ServerProviderUsageWindow | undefined;
  weekly: ServerProviderUsageWindow | undefined;
  instanceId: ProviderInstanceId;
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={150}
        render={
          <button type="button" className="siso-hud__rings" aria-label="Plans">
            {props.session && <LimitRing window={props.session} short="5h" />}
            {props.weekly && <LimitRing window={props.weekly} short="wk" />}
          </button>
        }
      />
      <PopoverPopup
        {...composerFloatingLayerProps}
        tooltipStyle
        side="top"
        align="end"
        padding="none"
        width="lg"
      >
        <div className="siso-hud__pop">
          <SisoPlans instanceId={props.instanceId} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function LimitRing({ window, short }: { window: ServerProviderUsageWindow; short: string }) {
  const pct = Math.max(0, Math.min(100, window.usedPercent));
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <span className={`siso-hud__ring is-${toneOf(pct)}`}>
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={r} className="siso-hud__track" />
        <circle
          cx="9"
          cy="9"
          r={r}
          className="siso-hud__fill"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
        />
      </svg>
      <span className="tabular-nums">{Math.round(pct)}%</span>
      <span className="siso-hud__muted">{short}</span>
    </span>
  );
}

type VoicePhase = "idle" | "listening" | "writing";

/** Tap to dictate, tap again to stop; Esc cancels. Text lands at the end of the box. Also beside send on the phone's
    resting composer (ChatComposer.tsx), where the HUD is hidden. A failure toasts: a phone has no hover title. */
export function SisoVoiceButton({
  getPrompt,
  setPrompt,
}: {
  getPrompt: () => string;
  setPrompt: (p: string) => void;
}) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const cancelled = useRef(false);

  const transcribe = useCallback(
    async (blob: Blob) => {
      setPhase("writing");
      try {
        const response = await fetch(
          resolvePrimaryEnvironmentHttpUrl("/api/siso/voice/transcribe"),
          {
            method: "POST",
            credentials: "include",
            headers: { "content-type": blob.type || "audio/webm" },
            body: blob,
          },
        );
        const body = (await response.json()) as { text?: string; error?: string };
        if (!response.ok) throw new Error(body.error ?? `Voice failed (${response.status})`);
        const text = (body.text ?? "").trim();
        if (text) {
          const prompt = getPrompt();
          setPrompt(prompt && !/\s$/.test(prompt) ? `${prompt} ${text}` : `${prompt}${text}`);
        }
        setError(null);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Voice failed";
        setError(message);
        toastManager.add({ type: "error", title: "Dictation failed", description: message });
      } finally {
        setPhase("idle");
      }
    },
    [getPrompt, setPrompt],
  );

  const start = useCallback(async () => {
    if (recorder.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/mp4"].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      cancelled.current = false;
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        recorder.current = null;
        if (cancelled.current || chunks.length === 0) return setPhase("idle");
        void transcribe(new Blob(chunks, { type: rec.mimeType }));
      };
      recorder.current = rec;
      rec.start();
      setError(null);
      setPhase("listening");
    } catch {
      const message = "The microphone is blocked or missing. Allow it for this site and try again.";
      setError(message);
      toastManager.add({ type: "error", title: "No microphone", description: message });
    }
  }, [transcribe]);

  const stop = useCallback((cancel: boolean) => {
    cancelled.current = cancel;
    recorder.current?.stop();
  }, []);

  useEffect(() => {
    if (phase !== "listening") return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && stop(true);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, stop]);
  useEffect(() => () => stop(true), [stop]);

  const label =
    phase === "listening"
      ? "Stop and write it down"
      : phase === "writing"
        ? "Writing it down"
        : (error ?? "Dictate");
  return (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      className="size-7"
      data-siso-voice={phase}
      aria-label={label}
      title={label}
      disabled={phase === "writing"}
      onClick={() => (phase === "listening" ? stop(false) : void start())}
    >
      {phase === "listening" ? (
        <SquareIcon />
      ) : phase === "writing" ? (
        <LoaderIcon className="animate-spin" />
      ) : (
        <MicIcon />
      )}
    </Button>
  );
}
