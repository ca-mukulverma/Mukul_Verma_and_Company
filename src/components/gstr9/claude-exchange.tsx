"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Bot, ClipboardCopy, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { download } from "./tally-pull";

// One exchange with Claude by file (docs/GSTR9.md §7.6): download the file
// for Claude, copy the prompt, then upload or paste Claude's answer file.
// The client's name goes into the file for Claude only.

export function ClaudeExchange({
  title,
  note,
  fileName,
  prompt,
  makeFile,
  onAnswer,
  disabled,
  disabledText,
}: {
  title: string;
  note: string;
  fileName: string;
  prompt: string;
  makeFile: () => unknown;
  // Reads the answer; throws with a message when it isn't right
  onAnswer: (text: string) => void;
  disabled?: boolean;
  disabledText?: string;
}) {
  const [pasted, setPasted] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const take = (text: string) => {
    try {
      onAnswer(text);
      setPasted("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read Claude's answer", { duration: 10_000 });
    }
  };
  return (
    <div className="space-y-2 rounded-md border border-violet-300 p-3 text-sm dark:border-violet-800">
      <div className="flex items-center gap-2 font-semibold">
        <Bot className="h-4 w-4 text-violet-600" /> {title}
      </div>
      <p className="text-xs text-muted-foreground">{note}</p>
      {disabled ? (
        <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{disabledText}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium">1.</span>
            <Button size="sm" variant="outline" onClick={() => download(fileName, JSON.stringify(makeFile(), null, 1))}>
              <Download className="mr-1 h-3.5 w-3.5" /> File for Claude
            </Button>
            <span className="font-medium">2.</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                navigator.clipboard
                  .writeText(prompt)
                  .then(() => toast.success("Prompt copied: paste it in Claude with the file"))
                  .catch(() => toast.error("The browser didn't allow copying"))
              }
            >
              <ClipboardCopy className="mr-1 h-3.5 w-3.5" /> Copy the prompt
            </Button>
            <span className="font-medium">3.</span>
            <input
              ref={input}
              type="file"
              accept=".json,.txt"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) take(await f.text());
                e.target.value = "";
              }}
            />
            <Button size="sm" onClick={() => input.current?.click()}>
              <Upload className="mr-1 h-3.5 w-3.5" /> Claude&apos;s answer file
            </Button>
          </div>
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">Or paste Claude&apos;s answer</summary>
            <Textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={5} className="mt-1 font-mono text-xs" />
            <Button size="sm" className="mt-1" disabled={!pasted.trim()} onClick={() => take(pasted)}>
              Use it
            </Button>
          </details>
        </>
      )}
    </div>
  );
}
