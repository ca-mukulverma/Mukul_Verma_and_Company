"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { SgDesk } from "./desk-client";
import { errText } from "./desk-client";

export const DeskContext = createContext<SgDesk | null>(null);

// The SG Desk engine; the screen draws again whenever it changes
export function useDesk(): SgDesk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("The desk is not loaded");
  useSyncExternalStore(desk.subscribe, desk.getVersion, desk.getVersion);
  return desk;
}

// Runs a step and shows a plain message when it fails
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (done) toast.success(done);
    return r;
  } catch (e) {
    toast.error(errText(e), { duration: 12_000 });
    return undefined;
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
