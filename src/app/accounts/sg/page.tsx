"use client";

import SgDeskPage from "@/app/dashboard/sg-desk/page";

// SG Desk in its own window (docs/ACCOUNTS.md): the same screens as before
export default function SgDeskWindow() {
  return (
    <div className="mx-auto max-w-7xl p-4 md:p-6">
      <SgDeskPage />
    </div>
  );
}
