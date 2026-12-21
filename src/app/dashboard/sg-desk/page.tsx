"use client";

import { DeskScreens } from "@/components/sg-desk/desk-page";

// SG Desk: S.G Industrial Traders' sales into their TallyPrime, for the MVC
// staff Admin allotted it to (docs/SG_DESK.md). Data in Cloudflare R2; Tally
// through the MV Company Tally extension on SG's Tally PC.
export default function SgDeskPage() {
  return <DeskScreens code="sg" />;
}
