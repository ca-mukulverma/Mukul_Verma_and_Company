-- Tagging people in task comments (docs/TASKS.md): the people a comment tags
-- with @name, by user id, so the right person is asked even when two share a name.

-- AlterTable
ALTER TABLE "TaskComment" ADD COLUMN "mentionIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
