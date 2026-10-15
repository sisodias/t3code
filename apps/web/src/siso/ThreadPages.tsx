/** SISO: pages an agent posted to the SISO console, on its thread (a strip above the messages) and on its seat page.
    Shaan, 14 Oct: "see these pages that it made for me... as opposed to me having to go on the console to find it".
    Read through /api/siso/pages (apps/server/src/siso/pagesRoute.ts); a click opens the page where "Open links in"
    says, which SISO Code defaults to the in-app browser. A dot marks pages newer than the last one opened here. */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useCallback, useEffect, useState } from "react";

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
        const next = ((await res.json()) as { pages: ConsolePage[] }).pages;
        // Same list as before: keep the old array so a 30 s pull redraws nothing.
        const before = lastPages.get(thread);
        if (before && JSON.stringify(before) === JSON.stringify(next)) return;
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

function PageChip({ page, onOpen }: { page: ConsolePage; onOpen: (page: ConsolePage) => void }) {
  return (
    <button type="button" className="siso-pages__chip" onClick={() => onOpen(page)}>
      <span className="siso-pages__title">{page.title}</span>
      <span className="siso-pages__time">{ago(page.ts)}</span>
    </button>
  );
}

function usePageOpener(threadRef: ScopedThreadRef | null | undefined, markSeen: () => void) {
  const openLink = useOpenLink(threadRef);
  return (page: ConsolePage) => {
    markSeen();
    void openLink(page.url).catch((error: unknown) => console.error(error));
  };
}

/** The strip above a thread's messages; nothing when the thread has posted no pages. */
export function ThreadPagesStrip({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { pages, unread, markSeen } = useThreadPages(threadRef);
  const open = usePageOpener(threadRef, markSeen);
  const [expanded, setExpanded] = useState(false);
  if (pages.length === 0) return null;
  const shown = expanded ? pages : pages.slice(0, STRIP_MAX);
  return (
    <div
      className="siso-pages"
      data-expanded={expanded || undefined}
      data-testid="siso-thread-pages"
    >
      <span className="siso-pages__label">
        {unread ? <span className="siso-pages__dot" aria-label="New page" /> : null}
        Pages
      </span>
      {shown.map((page) => (
        <PageChip key={page.id} page={page} onOpen={open} />
      ))}
      {pages.length > STRIP_MAX ? (
        <button
          type="button"
          className="siso-pages__more"
          onClick={() => {
            setExpanded((value) => !value);
            markSeen();
          }}
        >
          {expanded ? "Less" : `+${pages.length - STRIP_MAX}`}
        </button>
      ) : null}
    </div>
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
