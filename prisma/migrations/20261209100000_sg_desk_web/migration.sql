-- SG Desk in the portal (docs/SG_DESK.md): who is allotted the module

ALTER TABLE "User" ADD COLUMN "canUseSgDesk" BOOLEAN NOT NULL DEFAULT false;
