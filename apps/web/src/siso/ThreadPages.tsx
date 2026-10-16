/** SISO: pages an agent posted to the SISO console, on its thread (a strip above the messages) and on its seat page.
    Shaan, 14 Oct: "see these pages that it made for me... as opposed to me having to go on the console to find it".
    Read through /api/siso/pages (apps/server/src/siso/pagesRoute.ts); a click opens the page where "Open links in"
    says, which SISO Code defaults to the in-app browser. A dot marks pages newer than the last one opened here. */
import { AuthPreviewOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { openUrlInPreview } from "../browser/openFileInPreview";
import { applyPreviewServerSnapshot, readThreadPreviewState } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";
import { previewEnvironment } from "../state/preview";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useCallback, useEffect, useRef, useState } from "react";

import { useOpenLink } from "../browser/useOpenLink";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { usePrimaryEnvironmentId } from "../state/environments";

export type ConsolePage = { id: string; title: string; kind: string; ts: string; url: string };

const SEEN_KEY = "siso.pages.seen.";
const POLL_MS = 30_000;
const STRIP_MAX = 4;
// The last list read per thread, so reopening a thread draws its strip at once instead of popping it in a moment
// later and pushing the messages down.
const lastPages = new Map<string, ConsolePage[]>();

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
};

/** The thread's console pages, newest first, and whether the newest is unseen. The console lives on the primary
    environment's machine, so threads of other environments have none. */
export function useThreadPages(threadRef: ScopedThreadRef | null | undefined) {
  const primary = usePrimaryEnvironmentId();
  const thread = threadRef && threadRef.environmentId === primary ? threadRef.threadId : null;
  const [pages, setPages] = useState<ConsolePage[]>(() => (thread && lastPages.get(thread)) || []);
  const [seen, setSeen] = useState("");

  useEffect(() => {
    setPages((thread && lastPages.get(thread)) || []);
    if (!thread) return;
    setSeen(localStorage.getItem(SEEN_KEY + thread) ?? "");
    let live = true;
    const pull = async () => {
      try {
        const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/pages", { thread }), {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok || !live) return;
        const body: unknown = await res.json();
        if (!live) return;
        if (!body || typeof body !== "object" || !("pages" in body) || !Array.isArray(body.pages))
          return;
        const next = body.pages.filter(
          (page): page is ConsolePage =>
            !!page &&
            typeof page === "object" &&
            ["id", "title", "kind", "ts", "url"].every((key) => typeof page[key] === "string") &&
            /^https?:\/\//.test(page.url),
        );
        // Same list as before: keep the old array so a 30 s pull redraws nothing.
        const before = lastPages.get(thread);
        if (before && JSON.stringify(before) === JSON.stringify(next)) return;
        if (!lastPages.has(thread) && lastPages.size >= 100)
          lastPages.delete(lastPages.keys().next().value!);
        lastPages.set(thread, next);
        setPages(next);
      } catch {
        // Console or server away: keep the last list; the next pull retries.
      }
    };
    void pull();
    const timer = window.setInterval(
      () => document.visibilityState === "visible" && void pull(),
      POLL_MS,
    );
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [thread]);

  const newest = pages[0]?.ts ?? "";
  const markSeen = useCallback(() => {
    if (!thread || !newest) return;
    localStorage.setItem(SEEN_KEY + thread, newest);
    setSeen(newest);
  }, [newest, thread]);
  return { pages, unread: newest !== "" && newest > seen, markSeen };
}

function usePageOpener(threadRef: ScopedThreadRef | null | undefined, markSeen: () => void) {
  const openLink = useOpenLink(threadRef);
  return (page: ConsolePage) => {
    markSeen();
    void openLink(page.url).catch((error: unknown) => console.error(error));
  };
}

const outputTabs = new Map<string, string>();

/** Outputs reuse one native preview tab per thread, keeping the list beside the large browser stage. */
export function ThreadPagesStrip({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { pages, unread, markSeen } = useThreadPages(threadRef);
  const [expanded, setExpanded] = useState(false),
    [query, setQuery] = useState("");
  const [selected, setSelected] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const opening = useRef(false);
  const canOpen = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const navigatePreview = useAtomCommand(previewEnvironment.navigate, { reportFailure: false });
  const key = scopedThreadKey(threadRef);
  useEffect(() => {
    setQuery("");
    setSelected("");
    setError("");
  }, [key]);
  const open = async (page: ConsolePage) => {
    if (opening.current || !canOpen) return;
    opening.current = true;
    setBusy(true);
    setError("");
    try {
      const tabId = outputTabs.get(key),
        state = readThreadPreviewState(threadRef);
      if (tabId && state.sessions[tabId] && !state.suppressedTabIds.has(tabId)) {
        const result = await navigatePreview({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, tabId, url: page.url },
        });
        if (result._tag !== "Success") throw Error("The output preview could not be loaded.");
        applyPreviewServerSnapshot(threadRef, result.value);
        useRightPanelStore.getState().openBrowser(threadRef, tabId);
      } else {
        const result = await openUrlInPreview({ threadRef, url: page.url, openPreview });
        if (result._tag !== "Success") throw Error("The output preview could not be opened.");
        const opened = readThreadPreviewState(threadRef).activeTabId;
        if (opened) {
          if (outputTabs.size >= 100) outputTabs.delete(outputTabs.keys().next().value!);
          outputTabs.set(key, opened);
        }
      }
      setSelected(page.id);
      markSeen();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The output preview is unavailable.");
    } finally {
      opening.current = false;
      setBusy(false);
    }
  };
  if (pages.length === 0) return null;
  const shown = expanded
    ? pages.filter((page) => page.title.toLowerCase().includes(query.toLowerCase()))
    : pages.slice(0, STRIP_MAX);
  return (
    <section
      className="siso-pages"
      data-expanded={expanded || undefined}
      data-testid="siso-thread-pages"
      aria-label="Thread outputs"
    >
      <button
        type="button"
        className="siso-pages__label"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        {unread && <span className="siso-pages__dot" aria-label="New output" />}Outputs ·{" "}
        {pages.length}
      </button>
      {expanded && (
        <input
          className="siso-pages__search"
          type="search"
          aria-label="Find an output"
          placeholder="Find an output"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="siso-pages__outputs" data-list={expanded || undefined}>
        {shown.map((page) => (
          <button
            type="button"
            key={page.id}
            className={expanded ? "siso-pages__row" : "siso-pages__chip"}
            aria-pressed={selected === page.id}
            disabled={busy || !canOpen}
            onClick={() => void open(page)}
          >
            <span className="siso-pages__title">{page.title}</span>
            <span className="siso-pages__time">{ago(page.ts)}</span>
          </button>
        ))}
      </div>
      {!expanded && pages.length > STRIP_MAX && (
        <button type="button" className="siso-pages__more" onClick={() => setExpanded(true)}>
          All outputs
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {expanded && !shown.length && <p>No matching outputs.</p>}
    </section>
  );
}

/** The seat page's list of its thread's pages. */
export function SeatPages({ threadRef }: { threadRef: ScopedThreadRef | undefined }) {
  const { pages, unread, markSeen } = useThreadPages(threadRef);
  const open = usePageOpener(threadRef, markSeen);
  if (pages.length === 0)
    return <div className="text-xs text-muted-foreground">No pages posted to the console yet.</div>;
  return (
    <ul className="flex flex-col gap-1" data-testid="siso-seat-pages">
      {pages.map((page, i) => (
        <li key={page.id}>
          <button type="button" className="siso-pages__row" onClick={() => open(page)}>
            {i === 0 && unread ? <span className="siso-pages__dot" aria-label="New page" /> : null}
            <span className="siso-pages__title">{page.title}</span>
            <span className="siso-pages__time">{ago(page.ts)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
