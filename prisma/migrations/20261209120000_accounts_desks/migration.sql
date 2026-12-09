-- Accounts section: desks Admin allotted per staff member (docs/ACCOUNTS.md)
ALTER TABLE "User" ADD COLUMN "accountsDesks" JSONB;
