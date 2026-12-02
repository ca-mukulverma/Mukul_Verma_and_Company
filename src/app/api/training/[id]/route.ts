import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { forbidden, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { deleteTrainingSession } from "@/lib/gst-tools";

// DELETE /api/training/[id] – the session is complete: it is deleted with all
// its work and files (Admin, or the session's trainer)
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const session = await prisma.trainingSession.findUnique({ where: { id }, select: { trainerId: true } });
  if (!session) return notFound("This session has already been completed");
  if (!access.isAdmin && session.trainerId !== access.userId) return forbidden("Only Admin or the trainer can complete it");
  await deleteTrainingSession(id);
  return NextResponse.json({ ok: true });
}
