import { NextResponse } from "next/server";
import { deskRefused, deskUser } from "@/lib/accounts/server";

export const dynamic = "force-dynamic";

// Who is working in the Advitiya Imaging Desk window, and as what (docs/ACCOUNTS.md)
export async function GET() {
  const me = await deskUser("advitiya");
  if (!me) return deskRefused();
  return NextResponse.json(me);
}
