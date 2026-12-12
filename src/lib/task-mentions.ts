import { prisma } from "@/lib/prisma";

// Tagging people in task comments with @name (docs/TASKS.md).
//
// Who can be tagged: the people on the task (creator and assignees) and the
// Admins, who see every task. Admins and partners may also tag anyone else
// active; posting adds that person to the task as an assignee, the same
// people who may reassign a task. Nobody tags themselves or inactive staff.

export interface MentionPerson {
  id: string;
  name: string;
  role: string;
  // Not on the task: posting the comment adds them to it
  addsToTask: boolean;
}

interface TaskPeople {
  assignedById: string;
  assignees: { userId: string }[];
}

const mayAddPeople = (role: string) => role === "ADMIN" || role === "PARTNER";

// Everyone the commenter can tag on this task, people on the task first
export async function mentionablePeople(task: TaskPeople, commenter: { id: string; role: string }): Promise<MentionPerson[]> {
  const onTask = new Set([task.assignedById, ...task.assignees.map((a) => a.userId)]);
  const users = await prisma.user.findMany({
    where: {
      isActive: true,
      id: { not: commenter.id },
      ...(mayAddPeople(commenter.role) ? {} : { OR: [{ id: { in: [...onTask] } }, { role: "ADMIN" }] }),
    },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  });
  return users
    .map((u) => ({ ...u, role: String(u.role), addsToTask: !onTask.has(u.id) && u.role !== "ADMIN" }))
    .sort((a, b) => Number(onTask.has(b.id)) - Number(onTask.has(a.id)));
}

// The tags a comment may carry: ids the commenter can't tag are dropped
export async function resolveMentions(
  task: TaskPeople,
  commenter: { id: string; role: string },
  ids: string[] | undefined
): Promise<{ mentioned: MentionPerson[]; toAdd: string[] }> {
  const wanted = new Set((ids ?? []).filter((id) => id !== commenter.id));
  if (!wanted.size) return { mentioned: [], toAdd: [] };
  const allowed = await mentionablePeople(task, commenter);
  const mentioned = allowed.filter((p) => wanted.has(p.id));
  return { mentioned, toAdd: mentioned.filter((p) => p.addsToTask).map((p) => p.id) };
}

// The names of the people tagged in these comments, for showing the tags
export async function withMentionNames<T extends { mentionIds: string[] }>(comments: T[]) {
  const ids = [...new Set(comments.flatMap((c) => c.mentionIds))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return comments.map((c) => ({
    ...c,
    mentions: c.mentionIds.map((id) => byId.get(id)).filter((u): u is { id: string; name: string } => !!u),
  }));
}
