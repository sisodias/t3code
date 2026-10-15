// SISO: the composer's prompt bank. One icon beside the mic opens a searchable list of the playbook's prompts
// (siso-agent-playbook/prompts/*.md, served live by apps/server/src/siso/promptsRoute.ts); a click drops the prompt at
// the cursor to edit before sending, and "Save as prompt" turns what is typed into a new file in that folder.
import { BookTextIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { toastManager } from "../components/ui/toast";
import { composerFloatingLayerProps } from "../components/chat/composerEventScope";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";

interface SisoPrompt {
  file: string;
  title: string;
  text: string;
}

const PROMPTS_URL = () => resolvePrimaryEnvironmentHttpUrl("/api/siso/prompts");

export function SisoPromptBank(props: {
  getPrompt: () => string;
  insertPrompt: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<SisoPrompt[] | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(PROMPTS_URL(), { credentials: "include" }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { prompts?: SisoPrompt[] } | null;
    setPrompts(body?.prompts ?? []);
  }, []);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (prompts ?? []).filter((prompt) => {
      const haystack = `${prompt.title} ${prompt.file} ${prompt.text}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [prompts, query]);

  const save = async () => {
    const title = saving?.trim() ?? "";
    const text = props.getPrompt().trim();
    if (!title || !text) return;
    const response = await fetch(PROMPTS_URL(), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, text }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as {
      prompt?: SisoPrompt;
      error?: string;
    } | null;
    if (!response?.ok || !body?.prompt) {
      toastManager.add({
        type: "error",
        title: "Prompt not saved",
        description: body?.error ?? "SISO Code is not answering.",
      });
      return;
    }
    toastManager.add({ type: "success", title: `Saved ${body.prompt.file}` });
    setSaving(null);
    void load();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
        else setSaving(null);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            className="size-7"
            aria-label="Prompt bank"
            title="Prompt bank"
            data-testid="siso-prompt-bank"
          >
            <BookTextIcon />
          </Button>
        }
      />
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="end"
        padding="none"
        width="lg"
      >
        <div className="siso-prompts">
          <Input
            size="compact"
            autoFocus
            placeholder="Search prompts"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const first = shown[0];
              if (event.key !== "Enter" || !first) return;
              event.preventDefault();
              props.insertPrompt(first.text);
              setOpen(false);
            }}
          />
          <div className="siso-prompts__list" role="listbox" aria-label="Prompts">
            {prompts === null ? (
              <p className="siso-prompts__empty">Loading…</p>
            ) : shown.length === 0 ? (
              <p className="siso-prompts__empty">
                {prompts.length === 0 ? "No prompts in the playbook folder." : "No match."}
              </p>
            ) : (
              shown.map((prompt) => (
                <button
                  key={prompt.file}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="siso-prompts__item"
                  onClick={() => {
                    props.insertPrompt(prompt.text);
                    setOpen(false);
                  }}
                >
                  <span className="siso-prompts__title">{prompt.title}</span>
                  <span className="siso-prompts__preview">{prompt.text}</span>
                </button>
              ))
            )}
          </div>
          {saving === null ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                if (!props.getPrompt().trim()) {
                  toastManager.add({ type: "info", title: "Type a prompt first, then save it." });
                  return;
                }
                setSaving("");
              }}
            >
              Save what's typed as a prompt
            </Button>
          ) : (
            <form
              className="siso-prompts__save"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <Input
                size="compact"
                autoFocus
                placeholder="Title"
                value={saving}
                onChange={(event) => setSaving(event.target.value)}
              />
              <Button size="xs" type="submit" disabled={!saving.trim()}>
                Save
              </Button>
            </form>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
