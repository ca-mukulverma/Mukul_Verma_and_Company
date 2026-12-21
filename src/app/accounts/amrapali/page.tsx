"use client";

import { DeskScreens } from "@/components/sg-desk/desk-page";

// Amrapali Desk in its own window (docs/AMRAPALI_DESK.md): the SG Desk screens for Amrapali Jewellers Ratna Showroom
export default function AmrapaliDeskWindow() {
  return (
    <div className="mx-auto max-w-7xl p-4 md:p-6">
      <DeskScreens code="amrapali" />
    </div>
  );
}
