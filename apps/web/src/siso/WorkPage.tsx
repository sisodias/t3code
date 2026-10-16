// uihub: arc:timeline — list and in-place detail follow the existing SISO work surfaces.
import { useEffect, useState } from "react";
import { SisoConsoleFeed, SisoTaskIndex } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { SidebarInset } from "../components/ui/sidebar";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import "./work.css";

const STAGES = [
  "thought",
  "specced",
  "allocated",
  "building",
  "built",
  "tested",
  "preview",
  "feedback",
  "rework",
  "live",
  "integrated",
  "happy",
  "done",
  "dropped",
];
export function SisoWorkPage() {
  const [view, setView] = useState<"tasks" | "console">("tasks");
  const [tasks, setTasks] = useState<SisoTaskIndex | null>(null),
    [consoleFeed, setConsoleFeed] = useState<SisoConsoleFeed | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState(""),
    [stage, setStage] = useState(""),
    [selected, setSelected] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const read = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/work", { view }), {
          credentials: "include",
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw Error("Agent Base is unavailable. Retained records may be stale.");
        const body: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (view === "tasks") setTasks(Schema.decodeUnknownSync(SisoTaskIndex)(body));
        else setConsoleFeed(Schema.decodeUnknownSync(SisoConsoleFeed)(body));
        setError("");
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "The view could not be loaded.");
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), 30_000);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [view]);
  const allTasks = tasks?.tasks ?? [];
  const matchingTasks = allTasks.filter(
    (task) =>
      (!stage || task.stage === stage) &&
      `${task.id} ${task.title} ${task.owner ?? ""} ${task.project}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const posts = (consoleFeed?.posts ?? []).filter((post) =>
    `${post.title} ${post.agent ?? ""} ${post.body}`.toLowerCase().includes(query.toLowerCase()),
  );
  const task = matchingTasks.find((row) => row.id === selected) ?? matchingTasks[0];
  const post = posts.find((row) => row.id === selected) ?? posts[0];
  return (
    <SidebarInset className="h-svh min-h-0 overflow-y-auto md:h-dvh">
      <main className="siso-work">
        <header>
          <h1>Work</h1>
          <nav aria-label="Work views">
            {(["tasks", "console"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  setView(value);
                  setSelected("");
                }}
              >
                {value === "tasks" ? "Tasks" : "Console"}
              </button>
            ))}
          </nav>
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="siso-work__filters">
          <input
            aria-label="Search work"
            type="search"
            placeholder="Find a task, post or owner"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {view === "tasks" && (
            <select
              aria-label="Task stage"
              value={stage}
              onChange={(event) => setStage(event.target.value)}
            >
              <option value="">All stages · {allTasks.length}</option>
              {[...new Set([...STAGES, ...allTasks.map((row) => row.stage)])].map((value) => (
                <option key={value} value={value}>
                  {value} · {allTasks.filter((row) => row.stage === value).length}
                </option>
              ))}
            </select>
          )}
        </div>
        {view === "tasks" ? (
          <>
            <p>
              {matchingTasks.length} of {allTasks.length} tasks ·{" "}
              {
                allTasks.filter(
                  (row) => !["live", "happy", "done", "integrated", "dropped"].includes(row.stage),
                ).length
              }{" "}
              open{tasks ? ` · updated ${new Date(tasks.updated).toLocaleString()}` : " · loading"}
            </p>
            <div className="siso-work__columns">
              <div aria-label="Tasks">
                {matchingTasks.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    aria-pressed={task?.id === row.id}
                    onClick={() => setSelected(row.id)}
                  >
                    <strong>{row.short || row.title}</strong>
                    <small>
                      {row.id} · {row.stage} · {row.project} · {row.owner || "Unassigned"}
                    </small>
                  </button>
                ))}
              </div>
              <article aria-label="Selected task">
                {task && (
                  <>
                    <h2>{task.title}</h2>
                    <p>
                      {task.id} · {task.stage} · {task.priority}
                    </p>
                    <p>{task.next || "No next step recorded."}</p>
                    <p>
                      {task.stage === "live"
                        ? "Live stage recorded; behavior requires its own evidence."
                        : "This task has not reached the live stage."}
                    </p>
                    {task.shots && (
                      <div className="siso-work__shots">
                        {(["before", "after"] as const).map((side) => (
                          <figure key={side}>
                            <img
                              src={resolvePrimaryEnvironmentHttpUrl("/api/siso/work", {
                                view: "image",
                                path: task.shots![side],
                              })}
                              alt={`${side}: ${task.title}`}
                              loading="lazy"
                            />
                            <figcaption>{side}</figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </article>
            </div>
          </>
        ) : (
          <>
            {consoleFeed?.truncated && <p>Recent posts only; older history may be omitted.</p>}
            <div className="siso-work__columns">
              <div aria-label="Console posts">
                {posts.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    aria-pressed={post?.id === row.id}
                    onClick={() => setSelected(row.id)}
                  >
                    <strong>{row.title}</strong>
                    <small>
                      {row.agent || "Agent"} · {row.kind}
                      {row.resolved ? " · resolved" : row.answered ? " · answered" : ""}
                    </small>
                  </button>
                ))}
              </div>
              <article aria-label="Selected Console post">
                {post && (
                  <>
                    <h2>{post.title}</h2>
                    {post.kind === "html" ? (
                      <iframe
                        title={post.title}
                        src={resolvePrimaryEnvironmentHttpUrl("/api/siso/work", {
                          view: "html",
                          id: post.id,
                        })}
                        sandbox="allow-scripts allow-forms"
                      />
                    ) : (
                      <p className="siso-work__body">{post.body || "No text was included."}</p>
                    )}
                    {post.url && /^https?:\/\//.test(post.url) && (
                      <a href={post.url} target="_blank" rel="noopener noreferrer">
                        Open link
                      </a>
                    )}
                  </>
                )}
                {consoleFeed && !posts.length && <p>No matching posts.</p>}
              </article>
            </div>
          </>
        )}
      </main>
    </SidebarInset>
  );
}
