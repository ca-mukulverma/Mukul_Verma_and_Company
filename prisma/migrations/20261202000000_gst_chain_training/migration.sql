-- CreateEnum
CREATE TYPE "GstToolKind" AS ENUM ('GSTR1', 'GSTR2B', 'GSTR3B');

-- CreateEnum
CREATE TYPE "PurchaseBillList" AS ENUM ('TO_ENTER', 'NOT_IN_2B', 'DEFERRED');

-- CreateTable
CREATE TABLE "GstTool" (
    "id" CHAR(36) NOT NULL,
    "kind" "GstToolKind" NOT NULL,
    "scope" VARCHAR(200) NOT NULL,
    "clientId" CHAR(36),
    "itemId" CHAR(36),
    "trainingSessionId" CHAR(36),
    "partyName" VARCHAR(120),
    "gstin" VARCHAR(15),
    "frequency" "ComplianceFrequency" NOT NULL DEFAULT 'MONTHLY',
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "version" VARCHAR(40) NOT NULL,
    "state" JSONB,
    "savedAt" TIMESTAMP(3),
    "savedById" CHAR(36),
    "finalisedAt" TIMESTAMP(3),
    "finalisedById" CHAR(36),
    "workingAt" TIMESTAMP(3),
    "workingBytes" INTEGER,
    "summary" JSONB,
    "lockedById" CHAR(36),
    "lockToken" VARCHAR(40),
    "lockedAt" TIMESTAMP(3),
    "rawPurgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GstTool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GstToolFile" (
    "id" CHAR(36) NOT NULL,
    "toolId" CHAR(36) NOT NULL,
    "slot" VARCHAR(10) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "size" INTEGER NOT NULL,
    "storageKey" VARCHAR(250) NOT NULL,
    "uploaded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GstToolFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseBill" (
    "id" CHAR(36) NOT NULL,
    "clientId" CHAR(36) NOT NULL,
    "list" "PurchaseBillList" NOT NULL,
    "gstin" VARCHAR(15) NOT NULL,
    "supplier" VARCHAR(150),
    "kind" VARCHAR(10) NOT NULL,
    "docNo" VARCHAR(40) NOT NULL,
    "docKey" VARCHAR(120) NOT NULL,
    "docDate" DATE,
    "taxable" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "igst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "sgst" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "cess" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "firstMonth" DATE NOT NULL,
    "lastMonth" DATE NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneAt" TIMESTAMP(3),
    "doneHow" VARCHAR(20),
    "doneMonth" DATE,
    "doneById" CHAR(36),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PurchaseBill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierContact" (
    "id" CHAR(36) NOT NULL,
    "clientId" CHAR(36) NOT NULL,
    "gstin" VARCHAR(15) NOT NULL,
    "name" VARCHAR(150),
    "phone" VARCHAR(20),
    "email" VARCHAR(120),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplierContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingSession" (
    "id" CHAR(36) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "topic" VARCHAR(10) NOT NULL,
    "trainerId" CHAR(36) NOT NULL,
    "createdById" CHAR(36),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrainingSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GstTool_scope_key" ON "GstTool"("scope");

-- CreateIndex
CREATE INDEX "GstTool_clientId_kind_periodStart_idx" ON "GstTool"("clientId", "kind", "periodStart");

-- CreateIndex
CREATE INDEX "GstTool_itemId_idx" ON "GstTool"("itemId");

-- CreateIndex
CREATE INDEX "GstTool_trainingSessionId_idx" ON "GstTool"("trainingSessionId");

-- CreateIndex
CREATE INDEX "GstToolFile_toolId_idx" ON "GstToolFile"("toolId");

-- CreateIndex
CREATE INDEX "PurchaseBill_clientId_list_done_idx" ON "PurchaseBill"("clientId", "list", "done");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseBill_clientId_list_docKey_key" ON "PurchaseBill"("clientId", "list", "docKey");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierContact_clientId_gstin_key" ON "SupplierContact"("clientId", "gstin");

-- CreateIndex
CREATE INDEX "TrainingSession_trainerId_idx" ON "TrainingSession"("trainerId");

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ComplianceItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_trainingSessionId_fkey" FOREIGN KEY ("trainingSessionId") REFERENCES "TrainingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_savedById_fkey" FOREIGN KEY ("savedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_finalisedById_fkey" FOREIGN KEY ("finalisedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstTool" ADD CONSTRAINT "GstTool_lockedById_fkey" FOREIGN KEY ("lockedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GstToolFile" ADD CONSTRAINT "GstToolFile_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "GstTool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseBill" ADD CONSTRAINT "PurchaseBill_doneById_fkey" FOREIGN KEY ("doneById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierContact" ADD CONSTRAINT "SupplierContact_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingSession" ADD CONSTRAINT "TrainingSession_trainerId_fkey" FOREIGN KEY ("trainerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingSession" ADD CONSTRAINT "TrainingSession_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

