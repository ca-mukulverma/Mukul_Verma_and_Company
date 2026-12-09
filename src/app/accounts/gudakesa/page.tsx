"use client";

import dynamic from "next/dynamic";

// Gudakesa Desk in its own window (docs/ACCOUNTS.md). Loaded only here, so the
// rest of the MVC app stays light.
const GudakesaDesk = dynamic(() => import("@/components/accounts/gudakesa/desk").then((m) => m.GudakesaDesk), { ssr: false });

export default function GudakesaDeskWindow() {
  return <GudakesaDesk />;
}
