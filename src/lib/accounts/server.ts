// Server side of the Accounts section (docs/ACCOUNTS.md): who may open which
// desk, and the allotment list kept in R2 (so opening a desk never wakes Neon).
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions, getSessionUser } from "@/lib/auth";
import { readJson } from "@/lib/r2";
import { deskLevel } from "./desks";

export const ACCESS_KEY = "accounts/access.json";

// desk code -> the staff allotted it (Admin always has every desk)
export type AccessList = Record<string, { id: string; name: string; level: "staff" | "reviewer" }[]>;

export async function readAccess(): Promise<AccessList> {
  try {
    return (await readJson<AccessList>(ACCESS_KEY))?.data ?? {};
  } catch {
    return {};
  }
}

// The signed-in person on a desk, with the level the desk uses:
// admin | reviewer | staff. One staff member allotted alone is the reviewer.
export async function deskUser(code: string) {
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (!user || (session as { blocked?: boolean } | null)?.blocked) return null;
  const level = deskLevel(session?.user, code);
  if (!level) return null;
  let role: "admin" | "reviewer" | "staff" = level === "admin" ? "admin" : level;
  if (role === "staff") {
    const list = (await readAccess())[code] ?? [];
    if (list.length === 1 && list[0].id === user.id) role = "reviewer";
  }
  return { id: user.id, name: user.name ?? user.email ?? "Staff", email: user.email ?? "", role };
}
export type DeskUser = NonNullable<Awaited<ReturnType<typeof deskUser>>>;

export const deskRefused = () => NextResponse.json({ error: "This desk is only for Admin and the staff Admin allotted it to" }, { status: 403 });
export const deskBad = (error: string, status = 400) => NextResponse.json({ error }, { status });
