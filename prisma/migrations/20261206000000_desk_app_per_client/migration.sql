-- MVC Control Centre: more than one desktop app (Gudakesa Desk, SG Desk).
-- Each Desk client and each published version says which app it is for.
-- Existing rows are Gudakesa Desk. Adds two columns with a default; nothing else changes.

-- AlterTable
ALTER TABLE "DeskClient" ADD COLUMN "app" VARCHAR(20) NOT NULL DEFAULT 'GUDAKESA_DESK';

-- AlterTable
ALTER TABLE "DeskRelease" ADD COLUMN "app" VARCHAR(20) NOT NULL DEFAULT 'GUDAKESA_DESK';
