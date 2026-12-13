"use client";

import { toast } from "sonner";

// Calls /api/audit/<code>/<section>. Shows the server's error as a toast and returns null on failure.
export async function call<T = Record<string, unknown>>(code: string, section: string, method: "GET" | "POST" | "PUT" | "PATCH" = "GET", body?: unknown, query?: Record<string, string>): Promise<T | null> {
  const qs = query ? "?" + new URLSearchParams(query).toString() : "";
  try {
    const r = await fetch(`/api/audit/${code}/${section}${qs}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      toast.error(d.error ?? "Not done – try again");
      return null;
    }
    return d as T;
  } catch {
    toast.error("No internet – try again");
    return null;
  }
}

export const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export const day = (iso?: string | null) => (iso ? new Date(iso.length === 10 ? iso + "T00:00:00" : iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "–");
export const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
export const todayIst = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export async function sha256Hex(data: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Uploads a file the staff chose: link from the website, PUT to storage, then registered (photos: only the key). */
export async function uploadFile(code: string, file: File, kind: string, extra: { month?: string; bank?: string } = {}): Promise<string | null> {
  const buf = await file.arrayBuffer();
  const sha = await sha256Hex(buf);
  const type = file.type || "application/octet-stream";
  const link = await call<{ skip: boolean; key?: string; url?: string; contentType?: string }>(code, "files", "POST", { name: file.name, kind, size: file.size, sha256: sha, type });
  if (!link) return null;
  if (link.skip) {
    toast.info(`${file.name} is already there`);
    return null;
  }
  const put = await fetch(link.url!, { method: "PUT", headers: { "Content-Type": link.contentType ?? type }, body: buf }).catch(() => null);
  if (!put?.ok) {
    toast.error(`${file.name} not uploaded – try again`);
    return null;
  }
  if (kind === "photo") return link.key!;
  const reg = await call(code, "files", "PUT", { key: link.key, name: file.name, kind, size: file.size, sha256: sha, ...extra });
  return reg ? link.key! : null;
}
