-- GSTR 9 & 9C module (docs/GSTR9.md): outside parties, one job per GSTIN and
-- financial year, and the files kept on a job, and a lasting record of what
-- happened (passwords shown, logins, filings). New tables only; nothing
-- existing changes.

-- CreateEnum
CREATE TYPE "Gstr9Status" AS ENUM ('pending', 'working', 'sent_to_client', 'approved');

-- CreateEnum
CREATE TYPE "Gstr9cMode" AS ENUM ('compulsory', 'optional_filing', 'optional_not_filing');

-- CreateTable
CREATE TABLE "Gstr9Party" (
    "id" CHAR(36) NOT NULL,
    "legalName" VARCHAR(150) NOT NULL,
    "tradeName" VARCHAR(150),
    "gstin" VARCHAR(15) NOT NULL,
    "pan" VARCHAR(10),
    "address" TEXT,
    "contactPerson" VARCHAR(75),
    "phone" VARCHAR(15),
    "email" VARCHAR(75),
    "connectorId" CHAR(36),
    "tallyLedgerName" VARCHAR(100),
    "gstUsername" VARCHAR(75),
    "gstPassword" VARCHAR(255),
    "createdById" CHAR(36) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Gstr9Party_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Gstr9Job" (
    "id" CHAR(36) NOT NULL,
    "financialYear" INTEGER NOT NULL,
    "gstin" VARCHAR(15) NOT NULL,
    "clientId" CHAR(36),
    "partyId" CHAR(36),
    "status" "Gstr9Status" NOT NULL DEFAULT 'pending',
    "assignedToId" CHAR(36),
    "panTurnover" DECIMAL(15,2),
    "prevYearAato" DECIMAL(15,2),
    "gstr9cMode" "Gstr9cMode" NOT NULL DEFAULT 'optional_not_filing',
    "state" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "savedAt" TIMESTAMP(3),
    "savedById" CHAR(36),
    "remarks" TEXT,
    "gstr9Arn" VARCHAR(20),
    "gstr9FiledOn" DATE,
    "gstr9cArn" VARCHAR(20),
    "gstr9cFiledOn" DATE,
    "removePassword" BOOLEAN NOT NULL DEFAULT true,
    "billId" CHAR(36),
    "createdById" CHAR(36) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Gstr9Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Gstr9File" (
    "id" CHAR(36) NOT NULL,
    "jobId" CHAR(36) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "month" DATE,
    "fileName" VARCHAR(150) NOT NULL,
    "contentType" VARCHAR(80) NOT NULL,
    "storageKey" VARCHAR(200) NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "size" INTEGER NOT NULL,
    "gzipped" BOOLEAN NOT NULL DEFAULT false,
    "gst" JSONB,
    "uploadedById" CHAR(36),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Gstr9File_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Gstr9Party_gstin_key" ON "Gstr9Party"("gstin");

-- CreateIndex
CREATE INDEX "Gstr9Party_legalName_idx" ON "Gstr9Party"("legalName");

-- CreateIndex
CREATE UNIQUE INDEX "Gstr9Job_billId_key" ON "Gstr9Job"("billId");

-- CreateIndex
CREATE INDEX "Gstr9Job_clientId_idx" ON "Gstr9Job"("clientId");

-- CreateIndex
CREATE INDEX "Gstr9Job_partyId_idx" ON "Gstr9Job"("partyId");

-- CreateIndex
CREATE INDEX "Gstr9Job_assignedToId_idx" ON "Gstr9Job"("assignedToId");

-- CreateIndex
CREATE UNIQUE INDEX "Gstr9Job_financialYear_gstin_key" ON "Gstr9Job"("financialYear", "gstin");

-- CreateIndex
CREATE INDEX "Gstr9File_jobId_kind_idx" ON "Gstr9File"("jobId", "kind");

-- CreateIndex
CREATE INDEX "Gstr9File_storageKey_idx" ON "Gstr9File"("storageKey");

-- AddForeignKey
ALTER TABLE "Gstr9Party" ADD CONSTRAINT "Gstr9Party_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "Connector"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Party" ADD CONSTRAINT "Gstr9Party_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Gstr9Party"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_savedById_fkey" FOREIGN KEY ("savedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9File" ADD CONSTRAINT "Gstr9File_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Gstr9Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9File" ADD CONSTRAINT "Gstr9File_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "Gstr9Event" (
    "id" CHAR(36) NOT NULL,
    "jobId" CHAR(36),
    "partyId" CHAR(36),
    "action" VARCHAR(30) NOT NULL,
    "note" VARCHAR(500),
    "userId" CHAR(36),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Gstr9Event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Gstr9Event_jobId_createdAt_idx" ON "Gstr9Event"("jobId", "createdAt");

-- CreateIndex
CREATE INDEX "Gstr9Event_partyId_createdAt_idx" ON "Gstr9Event"("partyId", "createdAt");

-- AddForeignKey
ALTER TABLE "Gstr9Event" ADD CONSTRAINT "Gstr9Event_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Gstr9Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Event" ADD CONSTRAINT "Gstr9Event_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Gstr9Party"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr9Event" ADD CONSTRAINT "Gstr9Event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A job is a regular client's or an outside party's, never both
ALTER TABLE "Gstr9Job" ADD CONSTRAINT "Gstr9Job_one_owner" CHECK (("clientId" IS NULL) <> ("partyId" IS NULL));
