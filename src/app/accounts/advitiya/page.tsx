"use client";

import dynamic from "next/dynamic";

// Advitiya Imaging Desk in its own window (docs/ACCOUNTS.md section 6). Loaded only here, so the
// rest of the MVC app stays light.
const AdvitiyaDesk = dynamic(() => import("@/components/accounts/advitiya/desk").then((m) => m.AdvitiyaDesk), { ssr: false });

export default function AdvitiyaDeskWindow() {
  return <AdvitiyaDesk />;
}
