"use client";

import dynamic from "next/dynamic";

// Mangalnath & Clump Desk in its own window (docs/ACCOUNTS.md). Loaded only here, so the
// rest of the MVC app stays light.
const McDesk = dynamic(() => import("@/components/accounts/mc/desk").then((m) => m.McDesk), { ssr: false });

export default function McDeskWindow() {
  return <McDesk />;
}
