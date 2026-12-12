"use client";

import { Fragment, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ComponentProps, KeyboardEvent } from "react";
import axios from "axios";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// Tagging people in a task comment with @name (docs/TASKS.md). Type @ and a
// few letters, pick a name: the comment asks that person to reply. The tag is
// kept as the person's id, so two people with one name can't be mixed up.

export interface TagPerson {
  id: string;
  name: string;
  role: string;
  // Not on the task: posting the comment adds them to it
  addsToTask: boolean;
}

// The people to tag are loaded once per task per page load
const peopleRequests = new Map<string, Promise<TagPerson[]>>();
function loadPeople(taskId: string) {
  let request = peopleRequests.get(taskId);
  if (!request) {
    request = axios
      .get<{ people: TagPerson[] }>(`/api/tasks/${taskId}/people`)
      .then(({ data }) => data.people)
      .catch(() => {
        peopleRequests.delete(taskId);
        return [];
      });
    peopleRequests.set(taskId, request);
  }
  return request;
}

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "Admin",
  PARTNER: "Partner",
  BUSINESS_EXECUTIVE: "Executive",
  BUSINESS_CONSULTANT: "Consultant",
};
const roleLabel = (role: string) => ROLE_LABEL[role] ?? role.charAt(0) + role.slice(1).toLowerCase().replace(/_/g, " ");

// The tags still in the text: a tag whose @name was deleted no longer counts
export function activeTags(text: string, tags: TagPerson[]) {
  const seen = new Set<string>();
  return tags.filter((t) => text.includes(`@${t.name}`) && !seen.has(t.id) && seen.add(t.id));
}

// What a posted comment did, for the toast
export function postedMessage(data: { replyRequested?: boolean; askedNames?: string[]; addedToTask?: string[] }) {
  const added = data.addedToTask?.length ? ` ${data.addedToTask.join(", ")} added to the task.` : "";
  if (data.askedNames?.length) return `Posted – ${data.askedNames.join(", ")} asked to reply.${added}`;
  if (data.replyRequested) return `Posted – the others on the task are asked to reply.${added}`;
  return `Posted.${added}`;
}

// The @name being typed just before the caret, if any
function typedQuery(text: string, caret: number) {
  const match = /(?:^|\s)@([^@\n]{0,40})$/.exec(text.slice(0, caret));
  return match ? { query: match[1], start: caret - match[1].length - 1 } : null;
}

type MentionTextareaProps = Omit<ComponentProps<typeof Textarea>, "value" | "onChange"> & {
  taskId: string;
  value: string;
  onValueChange: (value: string) => void;
  tags: TagPerson[];
  onTagsChange: (tags: TagPerson[]) => void;
};

export const MentionTextarea = forwardRef<HTMLTextAreaElement, MentionTextareaProps>(function MentionTextarea(
  { taskId, value, onValueChange, tags, onTagsChange, onKeyDown, className, ...props },
  ref
) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLTextAreaElement);
  const [people, setPeople] = useState<TagPerson[] | null>(null);
  const [typing, setTyping] = useState<{ query: string; start: number } | null>(null);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    if (!typing || people) return;
    let active = true;
    loadPeople(taskId).then((p) => active && setPeople(p));
    return () => {
      active = false;
    };
  }, [typing, people, taskId]);

  const matches = useMemo(() => {
    if (!typing || !people) return [];
    const q = typing.query.trim().toLowerCase();
    if (!q) return people.slice(0, 8);
    const words = (name: string) => name.toLowerCase().split(/\s+/);
    return people
      .filter((p) => p.name.toLowerCase().startsWith(q) || words(p.name).some((w) => w.startsWith(q)))
      .slice(0, 8);
  }, [typing, people]);

  // Typing past a name that matches nobody (e.g. an email address) closes the list
  const open = !!typing && (people === null || matches.length > 0);

  const update = (text: string, caret: number) => {
    onValueChange(text);
    const next = typedQuery(text, caret);
    setTyping(next);
    if (next?.query !== typing?.query) setHighlight(0);
  };

  const pick = useCallback(
    (person: TagPerson) => {
      if (!typing) return;
      const caret = inputRef.current?.selectionStart ?? value.length;
      const inserted = `@${person.name} `;
      const text = value.slice(0, typing.start) + inserted + value.slice(caret);
      onValueChange(text);
      onTagsChange([...tags.filter((t) => t.id !== person.id), person]);
      setTyping(null);
      const at = typing.start + inserted.length;
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(at, at);
      });
    },
    [typing, value, tags, onValueChange, onTagsChange]
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open && matches.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setHighlight((h) => (h + step + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(matches[Math.min(highlight, matches.length - 1)]);
        return;
      }
    }
    if (open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setTyping(null);
      return;
    }
    onKeyDown?.(e);
  };

  const joining = activeTags(value, tags).filter((t) => t.addsToTask);

  return (
    <div className="w-full space-y-1">
      <Textarea
        {...props}
        ref={inputRef}
        value={value}
        className={className}
        onChange={(e) => update(e.target.value, e.target.selectionStart ?? e.target.value.length)}
        onKeyDown={handleKeyDown}
        onClick={(e) => setTyping(typedQuery(value, e.currentTarget.selectionStart ?? value.length))}
        onBlur={() => setTyping(null)}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
      />
      {open && (
        <div role="listbox" className="max-h-52 overflow-auto rounded-md border bg-popover p-1 text-sm shadow-sm">
          {people === null ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading people…</p>
          ) : (
            matches.map((p, i) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={i === highlight}
                // Keep the focus in the text box
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(p)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left",
                  i === highlight && "bg-accent text-accent-foreground"
                )}
              >
                <span className="truncate font-medium">{p.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {p.addsToTask ? `${roleLabel(p.role)} · not on task` : roleLabel(p.role)}
                </span>
              </button>
            ))
          )}
        </div>
      )}
      {joining.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Posting adds {joining.map((t) => t.name).join(", ")} to this task.
        </p>
      )}
    </div>
  );
});

// A comment's text with its tags highlighted
export function CommentText({ content, mentions }: { content: string; mentions?: { id: string; name: string }[] }) {
  const names = [...new Set((mentions ?? []).map((m) => m.name))].sort((a, b) => b.length - a.length);
  if (!names.length) return <>{content}</>;
  const pattern = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`, "g");
  return (
    <>
      {content.split(pattern).map((part, i) =>
        i % 2 === 1 ? (
          <span key={i} className="rounded bg-primary/10 px-0.5 font-medium text-primary">
            {part}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        )
      )}
    </>
  );
}
