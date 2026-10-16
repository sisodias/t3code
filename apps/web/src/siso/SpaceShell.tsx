// uihub: arc:timeline — existing workspace identities and native chat panes.
import { useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useThreadShells } from "../state/entities";
import ChatView from "../components/ChatView";
import { useAgentBase } from "./agentBase";
import { useOpenAgent, useSeatHosts } from "./OrgTree";
import { SisoChatInputScope, SisoSetFocusedThreadScope } from "./chatInputScope";
import "./spaces.css";

type Saved = { space: string; secondary: string; last: Record<string, string> };
const KEY = "siso.spaces.v1";
function load(): Saved {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) || "null");
    if (
      value &&
      typeof value === "object" &&
      "space" in value &&
      typeof value.space === "string" &&
      "secondary" in value &&
      typeof value.secondary === "string" &&
      "last" in value &&
      value.last &&
      typeof value.last === "object"
    )
      return {
        space: value.space,
        secondary: value.secondary,
        last: Object.fromEntries(
          Object.entries(value.last).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
      };
  } catch {
    /* Storage may be disabled. */
  }
  return { space: "", secondary: "", last: {} };
}
export function SpaceShell({
  threadRef,
  children,
}: {
  threadRef: ScopedThreadRef | null;
  children: ReactNode;
}) {
  const snapshot = useAgentBase(),
    hosts = useSeatHosts(),
    open = useOpenAgent(hosts);
  const shells = useThreadShells(),
    navigate = useNavigate();
  const [saved, setSaved] = useState(load),
    [focused, setFocused] = useState<"primary" | "secondary">("primary");
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1000px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1000px)");
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      /* Keep the current session usable. */
    }
  }, [saved]);
  const spaces = snapshot?.workspaces.filter((space) => space.nav) ?? [];
  const activeAgent = snapshot?.agents.find((agent) => agent.thread === threadRef?.threadId);
  const currentSpace = activeAgent?.workspace ?? saved.space;
  useEffect(() => {
    if (!threadRef || !currentSpace) return;
    const key = scopedThreadKey(threadRef);
    setSaved((previous) =>
      previous.space === currentSpace && previous.last[currentSpace] === key
        ? previous
        : { ...previous, space: currentSpace, last: { ...previous.last, [currentSpace]: key } },
    );
  }, [threadRef?.environmentId, threadRef?.threadId, currentSpace]);
  const available = shells.filter((shell) => !shell.archivedAt);
  const secondary = available.find(
    (shell) =>
      scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }) ===
        saved.secondary &&
      (shell.environmentId !== threadRef?.environmentId || shell.id !== threadRef.threadId),
  );
  const setFocusedThread = useContext(SisoSetFocusedThreadScope);
  const focusedThread =
    focused === "secondary" && wide && secondary
      ? { environmentId: secondary.environmentId, threadId: secondary.id }
      : threadRef;
  useLayoutEffect(() => {
    setFocusedThread(focusedThread);
    return () => setFocusedThread(null);
  }, [setFocusedThread, focusedThread?.environmentId, focusedThread?.threadId]);
  const crew = snapshot?.agents.filter((agent) => agent.workspace === currentSpace) ?? [];
  const goSpace = (id: string) => {
    setSaved((previous) => ({ ...previous, space: id }));
    const previous = available.find(
      (shell) =>
        scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }) ===
        saved.last[id],
    );
    if (previous) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: previous.environmentId, threadId: previous.id },
      });
      return;
    }
    const owner =
      snapshot?.agents.find((agent) => agent.workspace === id && (agent.navOwner || agent.main)) ??
      snapshot?.agents.find((agent) => agent.workspace === id);
    if (owner) void open(owner);
  };
  return (
    <div className="siso-spaces">
      <nav className="siso-spaces__strip" aria-label="Agent spaces">
        {spaces.map((space) => (
          <button
            type="button"
            key={space.id}
            aria-pressed={currentSpace === space.id}
            onClick={() => goSpace(space.id)}
          >
            {space.name}
          </button>
        ))}
      </nav>
      <div className="siso-spaces__crew">
        <span>Crew</span>
        {crew.map((agent) => (
          <button
            type="button"
            key={agent.id}
            onClick={() => void open(agent)}
            title={`${agent.name} · ${agent.status}`}
          >
            {agent.name}
            <small>{agent.status}</small>
          </button>
        ))}
        <label>
          Beside chat{" "}
          <select
            aria-label="Second chat"
            value={secondary ? saved.secondary : ""}
            onChange={(event) => {
              setFocused("primary");
              setSaved((previous) => ({ ...previous, secondary: event.target.value }));
            }}
          >
            <option value="">None</option>
            {available
              .filter(
                (shell) =>
                  shell.id !== threadRef?.threadId ||
                  shell.environmentId !== threadRef.environmentId,
              )
              .map((shell) => (
                <option
                  key={`${shell.environmentId}:${shell.id}`}
                  value={scopedThreadKey({
                    environmentId: shell.environmentId,
                    threadId: shell.id,
                  })}
                >
                  {shell.title || shell.id}
                </option>
              ))}
          </select>
        </label>
      </div>
      {!wide && secondary && (
        <button
          type="button"
          className="siso-spaces__phone"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: secondary.environmentId, threadId: secondary.id },
            })
          }
        >
          Open {secondary.title || "second chat"}
        </button>
      )}
      <div className="siso-spaces__panes" data-split={(wide && !!secondary) || undefined}>
        <div
          className="siso-spaces__pane"
          onPointerDownCapture={() => setFocused("primary")}
          onFocusCapture={() => setFocused("primary")}
        >
          <SisoChatInputScope.Provider value={focused === "primary" || !wide || !secondary}>
            {children}
          </SisoChatInputScope.Provider>
        </div>
        {wide && secondary && (
          <div
            className="siso-spaces__pane"
            onPointerDownCapture={() => setFocused("secondary")}
            onFocusCapture={() => setFocused("secondary")}
          >
            <SisoChatInputScope.Provider value={focused === "secondary"}>
              <ChatView
                key={saved.secondary}
                environmentId={secondary.environmentId}
                threadId={secondary.id}
                routeKind="server"
                reserveTitleBarControlInset={false}
              />
            </SisoChatInputScope.Provider>
          </div>
        )}
      </div>
    </div>
  );
}
