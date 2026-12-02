import { NextRequest, NextResponse } from "next/server";
import { badRequest, requireComplianceAccess } from "@/lib/compliance-api";
import { findOrCreateTool, loadTool, OpenInput, pageUrl, toolAccess } from "@/lib/gst-tools";

// GET /api/gst-tools/open – opens a tool's page (made on first open):
//   ?kind=GSTR2B&client=<id>&month=YYYY-MM     a client's 2B month (Compliance or the client's page)
//   ?kind=GSTR3B&item=<GSTR-3B item id>        a GSTR-3B period
//   ?tool=<id>                                 an existing tool
//   ?training=<session>&kind=GSTR1|GSTR2B|GSTR3B&party=<name>&month=YYYY-MM[&quarterly=1][&gstin=]
export async function GET(request: NextRequest) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const q = request.nextUrl.searchParams;
  // An existing tool (e.g. from a training session's list)
  const existing = q.get("tool");
  if (existing) {
    const tool = await loadTool(existing);
    if (!tool) return badRequest("Not found (a training session may have ended)");
    const a = await toolAccess(tool, access);
    if (!a.canView) return badRequest(a.why ?? "Not allowed");
    return NextResponse.redirect(new URL(pageUrl(tool.version, tool.id), request.url));
  }
  const kind = q.get("kind");
  if (kind !== "GSTR1" && kind !== "GSTR2B" && kind !== "GSTR3B") return badRequest("Unknown tool");
  let input: OpenInput;
  const training = q.get("training");
  if (training) {
    input = { kind, trainingSessionId: training, party: q.get("party") ?? "", gstin: q.get("gstin"), quarterly: q.get("quarterly") === "1", month: q.get("month") ?? "" };
  } else if (kind === "GSTR2B") {
    input = { kind, clientId: q.get("client") ?? "", month: q.get("month") ?? "" };
  } else if (kind === "GSTR3B") {
    input = { kind, itemId: q.get("item") ?? "" };
  } else {
    return badRequest("GSTR-1 opens from its period in Compliance");
  }
  const made = await findOrCreateTool(input, access);
  if (typeof made === "string") return badRequest(made);
  const tool = await loadTool(made.id);
  return NextResponse.redirect(new URL(pageUrl(tool!.version, made.id), request.url));
}
