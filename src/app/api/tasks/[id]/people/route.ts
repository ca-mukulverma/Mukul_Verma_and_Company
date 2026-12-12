import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { mentionablePeople } from "@/lib/task-mentions";

// GET /api/tasks/[id]/people – who the current user can tag with @name in a
// comment on this task (people on the task first). Same access as commenting.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: taskId } = await params;
  const currentUser = getSessionUser(await getServerSession(authOptions));
  if (!currentUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { assignedById: true, lastStatusUpdatedById: true, assignees: { select: { userId: true } } },
  });
  if (!task) return NextResponse.json({ error: "Task not found" }, { status: 404 });

  const hasPermission =
    currentUser.role === "ADMIN" ||
    task.assignedById === currentUser.id ||
    task.lastStatusUpdatedById === currentUser.id ||
    task.assignees.some((a) => a.userId === currentUser.id);
  if (!hasPermission) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  try {
    return NextResponse.json({ people: await mentionablePeople(task, currentUser) });
  } catch (error) {
    console.error("Failed to list people to tag:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Failed to load people" }, { status: 500 });
  }
}
