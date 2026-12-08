-- MVC Control Centre: sign-in IDs for people at a Desk client (SG Desk asks for an ID and password at start).
-- New table only; nothing else changes.

-- CreateTable
CREATE TABLE "DeskUser" (
    "id" CHAR(36) NOT NULL,
    "deskClientId" CHAR(36) NOT NULL,
    "login" VARCHAR(30) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "password" VARCHAR(100) NOT NULL,
    "role" VARCHAR(10) NOT NULL DEFAULT 'STAFF',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdBy" VARCHAR(60),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeskUser_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeskUser_deskClientId_login_key" ON "DeskUser"("deskClientId", "login");

-- AddForeignKey
ALTER TABLE "DeskUser" ADD CONSTRAINT "DeskUser_deskClientId_fkey" FOREIGN KEY ("deskClientId") REFERENCES "DeskClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
